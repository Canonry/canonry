# Set up Webflow for Canonry

Connect a project to a Webflow site to inspect public content and SEO evidence. A connection is enough for discovery. Apply a collection mapping only when you want to draft or publish CMS items.

## What you need

- A Canonry project with its own key or an account that can access it. Use a dedicated disposable Webflow site for release verification.
- A Webflow site token. Select only the scopes you need. Give the token to Canonry through stdin or an environment variable. It stays in the server’s configuration file.
- A Webflow plan that includes CMS for the draft workflow, a blog collection with a Rich Text body and Name and Slug fields, and a collection template that renders the article. For public checks, the page must be published on the selected Webflow hostname or custom domain.

| Work | Canonry authority | Webflow token scopes |
| --- | --- | --- |
| Verify a connection and list collections | `webflow.read-live` or `webflow.write` | `sites:read`, `cms:read` |
| Inspect inventory, editor values and public pages | `webflow.read-live` or `webflow.write` | Add `pages:read` for pages, `assets:read` for the asset library, and `components:read` for component properties |
| Collect a snapshot | `webflow.sync` | `sites:read`, `cms:read`, `pages:read` |
| Open stored SEO context or compare snapshots | Project read access | Retain the matching saved connection. No Webflow calls are made |
| Apply onboarding, create and edit drafts | `webflow.write` | `sites:read`, `cms:read`, `cms:write` |
| Upload an image or attach it to a draft | `webflow.write` | `assets:read` and `assets:write` for upload. Draft editing also needs the CMS scopes |
| Preview and apply static page metadata | `webflow.write` | `pages:read` and `sites:read`. Add `pages:write` to apply |
| Publish or unpublish one item | `webflow.publish` | `sites:read`, `cms:read`, `cms:write`, `pages:read` for URL evidence |

An unrestricted Canonry key can perform all of these operations. A grant for one project does not authorize another project. Canonry reports the Webflow write scopes it has actually used. [Webflow Data API scopes](https://developers.webflow.com/data/reference/scopes)

## Connect and inspect the site before mapping a collection

```bash
canonry webflow connect shop --site-id <site-id> --token-env WEBFLOW_SITE_TOKEN
canonry webflow inventory shop --section urls --host <site-host> --limit 25 --format json
canonry webflow page shop <page-id> --include components --format json
canonry webflow item shop <item-id> --collection <collection-id> --locale <locale-id> --source both --format json
canonry webflow seo-page shop --url https://www.example.com/blog/guide --format json
```

Use `--token-stdin` when piping from a secret manager. MCP omits connect so a site token never enters tool arguments. In MCP, ask `canonry_help` for “Webflow SEO” or “integrations”. Load the `webflow` toolkit when the client offers it. Provider-backed reads still require live access.

Choose the canonical host that serves the page directly. If the apex domain redirects to `www`, pass the `www` hostname to `--host`. Public reads refuse redirects to another hostname, even when both domains belong to the same site. Select the exact locale and CMS item ID. A content identity includes its site and locale. An inventory URL is a candidate for a public read. An editor title, staged CMS item, live CMS value and a public response can disagree. Read the four sources as separate evidence. Report a finding with its evidence ID, source and observation time. Follow `nextCursor` with the same selection until it is null. Preserve warnings, partial coverage and unavailable sources.

A finding about an existing element points to its source node. For an absent tag, match its evidence ID to `publicHtml.transport.contentHash`, the SHA-256 of the complete HTML response. A partial response cannot prove a tag is absent.

## Collect and compare public evidence

```bash
canonry webflow sync shop --host <site-host> --full --format json
canonry webflow seo-context shop --limit 20 --stored-only --format json
canonry webflow seo-context shop --snapshot <id> --url https://www.example.com/blog/guide --include content,metadata,links,signals --stored-only --format json
canonry webflow changes shop --since <earlier-id> --snapshot <later-id> --stored-only --format json
```

Sync takes a bounded sample per request. Continue with `--resume <cursor>` after `retryAt` if present. The compact SEO context lists identities, URLs and coverage. Request sections to retrieve full evidence and signals. Capture two snapshots for the same host and locale before and after a controlled public change. A partial collection cannot prove removal. Compare the evidence IDs in the returned diff with observations from each snapshot.

These excerpts illustrate compact and expanded results. Keep the actual DTO fields in integrations.

```json
{
  "snapshot": { "id": "snapshot-42", "status": "completed", "startedAt": "2026-12-05T10:00:00.000Z" },
  "rows": [{ "id": "observation-7", "kind": "cms", "authoredUrl": "https://www.example.com/blog/guide", "observedAt": "2026-12-05T10:00:04.000Z", "publicEvidence": null, "signals": null }],
  "nextCursor": null
}
```

```json
{
  "urlMatch": { "state": "exact", "identities": ["stable-item-locale-identity"] },
  "rows": [{
    "id": "observation-7",
    "publicEvidence": { "transport": { "status": 200, "observedAt": "2026-12-05T10:00:04.000Z" }, "headings": [{ "id": "heading-9", "level": 2, "text": "Guide" }] },
    "signals": {
      "search": { "grain": "named-page-query-rows", "coverage": { "state": "unavailable", "sourceAt": null }, "observedTotals": null },
      "analytics": { "grain": "host-and-landing-page", "sessions": null }
    }
  }]
}
```

Snapshot reads use only saved data. Search Console named page-query counts and property totals have different coverage. A missing integration or unsupported grain returns unavailable data. A measured zero remains zero. Traffic collection is optional. Stored-only mode offers `seo-context` and `changes`, with no Webflow live reads, writes, or sync.

## Draft, review and release one article

1. Run `canonry webflow onboard shop --collection blog` to review mappings. Add `--apply` to save them and create allowed missing fields.
2. Run `create-item` with a stable `--reference`, title, slug and body file. Reusing the reference returns an existing item with `adopted: true`. A slug owned by another reference produces a conflict.
3. Run `preview` for the exact staged revision. Use `--out review.html` to create a private local artifact. Pass its `lastUpdated` to `update-item --expected-updated`. Keep untouched fields off the request.
4. Use `upload-asset` to verify an image against downloaded bytes. The upload is public. Attach the asset to the staged item with `--image <field-slug>=asset:<asset-id>` and specify the placement alt text where needed.
5. After reviewing the new revision, run `publish-item --expected-updated <revision> --host <site-host>`. Check the API’s `published` and public delivery’s `served` separately. Allow a bounded read-only recheck for delayed delivery. Use `unpublish-item` to remove public delivery while retaining the staged item.

A verified image write receipt includes the original library `assetId` and the observed CMS placement `fileId`. Webflow can copy an image for each placement, so those IDs can differ. Preview and item reads leave the source `assetId` null when they cannot verify it. Use the observed `fileId` and placement alt for review. The library asset keeps its own alt value.

Canonry can change CMS item fields, upload CMS images and save supported static metadata. Make primary-locale static copy and template layout edits in the Designer. `set-meta --dry-run` previews configuration and public observations. Applying it saves settings without publishing the site. [Webflow item publishing](https://developers.webflow.com/data/docs/working-with-the-cms/publishing) · [Webflow page localization](https://developers.webflow.com/data/docs/working-with-localization/localize-pages)

### Install the per-post JSON-LD embed once

Onboard with `--structured-data` and apply the mapped field. In the Designer, open the collection template. Add a Code Embed and put the dynamic structured-data **field value** between the tags below. Use the Designer’s field binding control. Publish the template through the site’s normal editorial process.

```html
<script type="application/ld+json">
  <!-- Insert the mapped JSON-LD field with the Designer's field binding control. -->
</script>
```

Replace the comment with the binding. Use `--structured-data-file article.json` on draft create or update. Canonry validates and safely encodes the JSON string before saving it. After item publication, run `canonry webflow schema-check shop <item-id> --host <site-host>` to compare the intended and public graphs. `templateEmbedMissing` points to an absent or unbound embed. Malformed blocks, divergent graph facts and stale public content have separate evidence. The check cannot establish rich-result eligibility. [Webflow CMS code embeds](https://help.webflow.com/hc/en-us/articles/33961231479699-Custom-code-embed)

## Troubleshooting

| Result | What to check |
| --- | --- |
| `INTEGRATION_NOT_CONNECTED` or authentication error | Confirm project and site IDs. Reconnect after rotating a token. |
| `FORBIDDEN` | Check both the Canonry grant and the Webflow token scope. A stored-only policy can also block live work. |
| `CONFLICT` | Review the current staged revision, slug and reference. Send edits only against a newly reviewed revision. |
| `VALIDATION_ERROR` | Review the live field mapping and the reported unsupported elements or fields. |
| `UNKNOWN_OUTCOME` | For create, look up the same reference, collection and locale before retrying. For updates or publishing, read the staged or live item and verify what changed. |
| Read-back mismatch or public content still old | Inspect `applied`, `mismatched`, publication status and the public evidence timestamp. Check the public URL again without resending a write. |
| API rate limit | Wait for the reported retry time. Continue snapshot collection with its existing resume cursor. |

See the [onboarding and draft guide](webflow-onboarding.md) for field configuration and [the testing guide](testing.md) for disposable-site release checks.
