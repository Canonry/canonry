# Webflow test site captures

Captured on December 7, 2026 from a disposable Webflow site. The site and resource IDs and URLs use placeholders. The tests use the following response bodies.

| Method and path | Status | Fixture keys |
|---|---:|---|
| GET `/v2/sites/{site_id}` | 200 | `site` |
| GET `/v2/sites/{site_id}/pages?limit=1&offset=0` | 200 | `pages` |
| GET `/v2/pages/{page_id}` | 200 | `page`, `templatePage`, `homePage` |
| GET `/v2/sites/{site_id}/assets?limit=1&offset=0` | 200 | `assets` |
| GET `/v2/assets/{asset_id}` | 200 | `asset` |
| GET `/v2/sites/{site_id}/collections` | 200 | `collections` |
| GET `/v2/collections/{collection_id}` | 200 | `collection` |
| POST `/v2/collections/{collection_id}/fields` | 200 | `createField` |
| GET `/v2/collections/{collection_id}/items?limit=100&offset=0` | 200 | `items` |
| GET `/v2/collections/{collection_id}/items/{item_id}` | 200 | `item` |
| POST `/v2/collections/{collection_id}/items` | 202 | `createItem` |
| PATCH `/v2/collections/{collection_id}/items/{item_id}` | 200 | `updateItem` |

`page-dom.json` has six representative nodes from `GET /v2/pages/{page_id}/dom?limit=100&offset=0`.
The December 7, 2026 response had status 200 and 88 nodes. The fixture keeps the original pagination metadata.
The tests construct additional windows from this excerpt to simulate pagination and changes between requests.
The site returned HTTP 409 for the list of live CMS items. The successful live-list tests use simulated rows from the recorded staged item.

The dedicated site returned 200 on December 7, 2026 for both component reads.
The component and first property IDs match the instance in `page-dom.json`.
The capture replaces text, labels and identifiers with placeholders.

| Endpoint under `/v2/sites/{site_id}/components/{component_id}/` | File |
|---|---|
| `dom?limit=100&offset=0` | `component-dom.json` |
| `properties?limit=100&offset=0` | `component-properties.json` |
