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

## Create and review a CMS draft

Apply the collection mapping first. To create or edit a draft, use a Webflow token with `cms:write` and a Canonry key with `webflow.write`. Preview requires `webflow.read-live`, `webflow.write`, or an unrestricted Canonry key.

```bash
canonry webflow create-item shop --reference blog-guide-1 --title 'Store guide' --slug store-guide --body-file guide.md --format json
canonry webflow preview shop <item-id> --out review.html --format json
canonry webflow update-item shop <item-id> --expected-updated <preview.lastUpdated> --body-file guide-revised.html --format json
```

Use the same reference when you repeat a create. Canonry returns an existing matching item with `adopted: true`. A slug used by another item causes a conflict. If a response reports `UNKNOWN_OUTCOME`, run `canonry webflow items shop --collection <id-or-slug> --reference blog-guide-1 --source staged` in the same locale. If the item appears, rerun the original create to adopt it. If it remains missing, Canonry keeps the unresolved attempt and refuses to send a second create. For an uncertain update, preview the staged item again before making a new edit.

Update sends only the fields supplied and saves them to the staged version. Before the PATCH, Canonry checks `lastUpdated`. A stale revision fails with `CONFLICT`. Canonry serializes its own requests. Webflow’s staged API does not offer an atomic revision condition, so an independent Designer edit between the revision read and the PATCH can still race the update. After each write, Canonry reads the staged item and reports the `applied` and `mismatched` fields. A mismatch exits with an error. None of these commands publish a staged change.

Use `--summary` and `--published-date` for mapped fields. Repeat `--field <slug>=<value>` for custom fields. Use the collection’s option or reference ID for an option or reference value, comma-separated IDs for multiple references, and JSON for the mapped structured-data field. File and image fields require an asset-specific operation. Use `--locale` on every step to select the same locale.

The review shows the staged revision, the exact field names that differ from the live item if its comparison is available, title and description sources, ordered headings, links with anchor text, images with alt text, and available mapped schema references. Its HTML has no scripts, interactive links, or external image loads. It shows the content in a local review layout. Keep the file private.

### Rich Text conversion

Canonry accepts the Webflow Rich Text elements it can verify on readback:

- Paragraphs and headings `h1` through `h6`
- Ordered and unordered lists with `li` entries, and block quotes
- Links and text formatting `strong`, `b`, `em`, `i`, `sup`, `sub`, `code` and `pre`
- Images with alt text and captions in `figure` and `figcaption`
- Line breaks and rules, and existing `wf-component` instances with their saved IDs and `wf-prop` values

Webflow’s editor also supports videos, rich media and custom code. The draft converter refuses markup it cannot safely round-trip, including scripts, iframe embeds, unsupported HTML attributes, and Markdown that produces tables or task checkboxes. When changing only another field, omit the body to preserve the existing Rich Text exactly. [Webflow Rich Text elements](https://help.webflow.com/hc/en-us/articles/33961256808467-Rich-text-element-overview) · [Components in Rich Text](https://developers.webflow.com/data/docs/working-with-the-cms/components-in-rich-text)

## Release one reviewed CMS item

Review the staged item with `canonry webflow preview`. Pass its `lastUpdated` value to publish.

```bash
canonry webflow publish-item shop <item-id> --expected-updated <preview.lastUpdated> --format json
canonry webflow unpublish-item shop <item-id> --format json
```

These commands require the Canonry `webflow.publish` grant or an unrestricted key. The Webflow token needs `sites:read`, `cms:read`, and `cms:write`. Public URL resolution uses `pages:read`. Use `--locale` to release just one translation. Use `--host` to select a connected hostname when several domains are available.

Publication refuses an archived item or a stale revision. Canonry submits one CMS item write and checks its live Webflow revision before checking the public URL. Webflow’s publish endpoint has no atomic revision condition. Canonry checks for competing Canonry operations and compares the live item with the reviewed staged item on read-back.

Read `submission`, `published`, and `served` separately. A public 200 with an old title or body can still report `served: false`. The public receipt records status, final URL, title and body verification, redirects, canonical, robots directives, headings, and schema types when present. It leaves crawlability and search indexing unverified. A slug change leaves the former URL unresolved in the receipt. A delayed page gets a bounded read-only recheck. Check the live and public results before authorizing another release.

Unpublish removes the live version for the chosen locale and verifies the draft remains intact. The API uses `POST /api/v1/projects/{name}/webflow/items/{itemId}/publish` and `POST /api/v1/projects/{name}/webflow/items/{itemId}/unpublish`. The corresponding tools are `canonry_webflow_publish_item` and `canonry_webflow_unpublish_item`.


## Image attachments

Upload a public image with `canonry webflow upload-asset`, then pass its ID to draft create or update using `--image hero=asset:<id>`. Pass `--image-alt hero=<text>` for an individual placement. The draft payload uses the existing asset's `fileId` and public `url`, with an optional `alt`. The draft read-back verifies identity and alt. It reports a WebP cover warning without changing the asset or other placements. [Webflow field value reference](https://developers.webflow.com/data/reference/field-types-item-values), [Webflow OpenAPI](https://github.com/webflow/openapi-spec/blob/main/openapi/v2.yml).

Canonry reserves the asset with an MD5, uploads the signed multipart form through the egress guard, and hashes the downloaded public image. The receipt contains the asset ID and verified hash. Signed upload targets and fields stay internal. [Webflow asset upload reference](https://developers.webflow.com/data/reference/assets/assets/create).
