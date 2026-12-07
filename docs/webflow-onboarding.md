# Webflow Collection Onboarding

Connect the project with a site token that can read Sites and CMS. Preview the collection before authorizing field creation.

```bash
canonry webflow onboard mysite --format json
canonry webflow onboard mysite --collection posts \
  --map body=article-copy --map seoTitle=search-title --format json
canonry webflow onboard mysite --collection posts \
  --map body=article-copy --map seoTitle=search-title --apply --format json
```

Supply the same collection and overrides when applying. Use the field slug as the value of each `--map`. The preview reports missing requirements and ambiguous candidates. If several collections look like a blog, choose one by ID or slug. If the site has no collections, create the blog collection and its template page in Webflow Designer first.

| Canonry field | Webflow type | Required for publishing |
|---|---|---|
| `title` | Built-in Name | Yes |
| `slug` | Built-in Slug | Yes |
| `body` | Rich Text | Yes |
| `reference` | Plain Text | Yes |
| `summary` | Plain Text | |
| `coverImage` | Image | |
| `author` | Reference | |
| `publishedDate` | Date/Time | |
| `structuredData` | Plain Text | |

Apply can add `canonry-reference` and, when requested with `--structured-data`, `canonry-structured-data`. Webflow requires CMS write access to create fields. Canonry keeps these fields optional in Webflow so existing items do not need a reference or structured data. Applying leaves other fields untouched and saves the resolved mapping after verifying field creation. If Webflow cannot confirm a write, preview again to see what is present before applying.

The JSON inventory includes field IDs, slugs, types, flags, reference collection IDs, and site and CMS locale IDs. Optional SEO mappings cover SEO title, description, social image, image alt, canonical URL, author, category, tags, and modified date. A confirmed mapping records the field choice. Template binding stays unverified until the template or public output is checked.

The API exposes a live preview at `GET /api/v1/projects/{name}/webflow/onboard` and applies a plan at `POST` on the same path with `"apply": true`. The Webflow MCP toolkit offers `canonry_webflow_onboard` for preview and `canonry_webflow_onboard_apply` for approved writes.
