# Social post stats

Canonry can read the posts a business publishes on its own social accounts and keep their numbers over time: views, viewers, clicks, reactions, comments and shares. It only reads. It never publishes, edits or deletes a post.

Facebook Pages are the first platform. Other platforms plug into the same storage, sync and API.

## Connect a Facebook Page

You need the Page's id and a Page access token whose app has two permissions, `read_insights` and `pages_read_engagement`. See Meta's guide to [access tokens](https://developers.facebook.com/docs/facebook-login/guides/access-tokens). If the Meta app requires proof of its secret, also send the app secret.

Put the key in a file, so it stays out of your shell history:

```json
{ "accessToken": "<page access token>", "appSecret": "<optional app secret>" }
```

```sh
canonry social-stats connect <project> --platform facebook --account-id <page id> --credentials-file facebook-page.json
canonry social-stats sync <project>
```

Delete the file afterwards. Canonry checks that the token works and belongs to that Page before it saves anything. The token is stored in `~/.canonry/config.yaml` (`socialStats.connections`), never in the database, API answers or logs.

A project can connect several accounts. In an Advanced portfolio, add `--target-key` (a Property's stable key) to say which Property the account belongs to. Connecting the same account again replaces its key and Property and keeps its posts.

## Keep the numbers up to date

Connecting creates no schedule. The combined `data-refresh` includes connected accounts, or give the job its own time:

```sh
canonry schedule set <project> --kind social-stats-sync --preset daily
```

Sync daily. Platforms report a post's total since it went out and keep no history, so the numbers of a day without a sync cannot be recovered.

An account's first sync reads the last 365 days of posts. Later syncs read the last 90 days again, or back to the newest stored post when that is older. `--days`, 1 to 730, overrides both. If an account's first sync asks for fewer days, the older posts are not read later on their own: ask for them with a larger `--days`. A post older than the window keeps its last reading.

## Read the numbers

```sh
canonry social-stats posts <project> --start 2026-12-01 --history
```

- **One reading per post and UTC day:** a second sync on the same day replaces that day's reading. A number the platform leaves out the second time keeps its earlier value.
- **Totals, not daily counts:** each number counts everything since the post went out. The growth between two days is the difference between their readings.
- **`null` is not zero:** it means the platform gave no number. `0` is a measured zero.
- **Views and viewers:** `views` counts every time the post was seen, `viewers` the different people who saw it.

`--history` adds every reading. Without it, each post has only its latest one.

## Commands, API and agent tools

| Task | CLI | API | MCP |
|---|---|---|---|
| Connect | `social-stats connect` | `POST /api/v1/projects/{name}/social-stats/connect` | not offered: it takes a key |
| Accounts, last sync and stored posts | `social-stats status` | `GET /api/v1/projects/{name}/social-stats/status` | `canonry_social_stats_status` |
| Sync now | `social-stats sync` | `POST /api/v1/projects/{name}/social-stats/sync` | `canonry_social_stats_sync` |
| Posts and their numbers | `social-stats posts` | `GET /api/v1/projects/{name}/social-stats/posts` | `canonry_social_stats_posts` |
| Disconnect | `social-stats disconnect` | `DELETE /api/v1/projects/{name}/social-stats/connections/{platform}/{accountId}` | not offered |

Disconnecting removes the key and keeps the posts already read. Deleting the project deletes them.

## When a sync fails

The run records the reason, and `status` shows it under `lastSync.error`.

| `details.reason` | What helps |
|---|---|
| `social-stats-reconnect` | The key expired, was revoked or belongs to another account. Connect the account again with a new key. |
| `social-stats-permission` | The key lacks a permission. Add it, then connect the account again. |

A rate limit or an outage needs no action: the next sync reads the same posts again. One account's failure does not stop the others.
