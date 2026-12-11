# Count citations to your pages on shared sites

A project can own a GitHub repository or an npm package without owning the entire site.
An **owned URL prefix** tells Canonry which links count as citations to that project.
The same setting works in Simple and Advanced Measurement projects.
It has no effect on brand mentions or the sites that Agent Readiness scans.

## Add a prefix

1. Open the project and select **More → Project settings → Edit settings**.
2. Under **Owned URL prefixes**, enter one host and path per line.
3. Select **Save changes**.

For an existing project, use the CLI to add individual entries and check the saved list.

```sh
canonry project update canonry-oss \
  --add-owned-url github.com/Canonry/canonry \
  --add-owned-url npmjs.com/package/@canonry/canonry
canonry project show canonry-oss
```

Use `--owned-url` on `project create` or `project update` to set the complete list.
Repeat the flag for each entry.
To remove one entry, use `--remove-owned-url`.

## Choose the right path

| Prefix | What counts |
| --- | --- |
| `github.com/Canonry/canonry` | The repository and its subpages, including issues and files |
| `github.com/Canonry` | The organization page and every repository under it |
| `npmjs.com/package/@canonry/canonry` | The package and its subpages |

Each project accepts up to 20 prefixes.
Each entry needs a host with a public suffix and at least one path segment.
The scheme is optional. Only HTTP and HTTPS are valid.
Omit wildcards, query strings and fragments.
For a whole site that you own, use **Owned domains**.

Canonry ignores case, a leading `www.`, and query strings and fragments on cited links.
Other subdomains do not match.
The repository prefix above matches `github.com/canonry/canonry/blob/main/README.md?utm_source=openai`.
It excludes `github.com/Canonry/canonry-fork`.
On a case-sensitive site, two paths that differ only in case count together.

Canonry checks source links and resolved URLs. An unresolved Gemini redirect alone cannot establish a path match.
A source title can identify a domain only.
An engine that supplies no sources still reports citation coverage as unmeasured.

## Check the results

The cited page list uses the current prefixes. To see only pages that count as your own, run this command.

```sh
canonry citations urls canonry-oss --category own
```

New sweeps use the saved prefixes. A sweep in progress keeps the settings it started with.
Changes to the list leave the citation state of stored answers unchanged.

To rescore earlier answers after you add or remove a prefix, first preview the changes on the database host.

```sh
canonry backfill answer-visibility --project canonry-oss --dry-run
```

The backfill also checks other answer fields, including mentions, against the current project settings.
After you review the preview, run the backfill to update changed rows.

```sh
canonry backfill answer-visibility --project canonry-oss
```

## API, MCP and project files

Use `ownedUrlPrefixes` on `POST /api/v1/projects`, or on `PUT` or `PATCH` for `/api/v1/projects/{name}`.
The MCP tools `canonry_project_upsert` and `canonry_project_update` accept the same field under `request`.
Read the saved list with `canonry_project_get`.

Apply and export use the same field under `spec`.
To preserve the list, omit the field.
To clear it, send `ownedUrlPrefixes: []`.

```yaml
spec:
  ownedUrlPrefixes:
    - github.com/Canonry/canonry
    - npmjs.com/package/@canonry/canonry
```
