# Open-source Canonry documentation

This standalone site is built from this checkout. It does not connect to an instance or need credentials. Install workspace dependencies at the repository root with the pinned pnpm. Run `npm ci --ignore-scripts` in `docs/site`, then `npm test` and `npm start` in that directory. Open http://localhost:8080. Set `PORT` to change the listener.

## Find a page

Open `/directory` for the grouped directory, `/directory.json` for stable machine-readable links, or `/llms.txt` for a compact Markdown index. Each JSON entry includes the title, section, canonical URL, explicit Markdown URL and source. The version identifies the open-source package. GitHub Actions also records the checkout revision, which is null for local builds without `GITHUB_SHA`.

## Request contract

Each revision is an immutable build. A page is identified by path and representation. No session state, writes or runtime GitHub fetches. Concurrent requests only read the same revision. A failed build produces no new deployment.

| Request | Matching build entry | Response |
| --- | --- | --- |
| GET or HEAD, browser | Page | HTML with Markdown alternate |
| GET or HEAD, curl default or preferred text/markdown | Page | Markdown with canonical link |
| GET or HEAD, explicit .md suffix | Page | Markdown regardless of client |
| GET or HEAD, asset | Exact entry | File with its own MIME type |
| GET or HEAD, unknown path | None | 404 |
| Other method | Any | 405 |

Rebuild on changes to guides or registries. Add user-facing guides to `guides.mjs`. Generated reference pages use the same CLI catalog, OpenAPI builder and MCP registry as the product. No catalog snapshots are checked in. The docs describe the source version printed in the navigation, which can be newer than npm. For published-only docs, pin the build trigger to release tags.

## Generate in GitHub Actions

The [Open source docs workflow](../../.github/workflows/docs.yml) builds from the checkout on pull requests, pushes to main and manual runs. The existing change policy keeps owner response tests local. Other builds must pass the response tests before upload. Every build checks that all pages have a directory entry.

Each successful run keeps a `canonry-docs-<sha>-<attempt>` artifact for 14 days. Download and unzip a trusted main build, then run `node serve.mjs` in the extracted directory. The archive contains the generated `dist/` and the standalone server. No package install, production credentials or separate docs repository is needed. The server handles content negotiation, so keep it with the files.

GitHub Actions only generates the artifact. The optional hosting steps below build from a source checkout and require a separate deployment.

## Launch on Cloud Run

Use a dedicated service and a runtime service account with no project roles. Run from the repository root with the intended Google Cloud project active. Use a regional Artifact Registry Docker repository that already exists. Provide REGION, REPOSITORY and DOCS_ACCOUNT (service account email). Review project, billing and public access before deploying.

```sh
gcloud builds submit --config docs/site/cloudbuild.yaml \
  --substitutions="_REGION=$REGION,_REPOSITORY=$REPOSITORY,_DOCS_ACCOUNT=$DOCS_ACCOUNT" .
```

The build runs the docs checks before pushing an image tagged by build ID. A Cloud Build trigger can run the same config from this repository on release tags. Never pass Canonry credentials to this service.

For production, route `docs.canonry.ai` to the service with a Google HTTPS load balancer, certificate and DNS pointing to its reserved IP. Alternatively, in a supported region, use [Cloud Run domain mapping](https://cloud.google.com/run/docs/mapping-custom-domains) (Preview). After verifying ownership, create a mapping for `docs.canonry.ai` to `canonry-docs`. Publish **only** the records Cloud Run returns for that subdomain. Leave the apex and existing services alone. Wait for TLS before adding public links.

```sh
curl -fsS https://docs.canonry.ai/cli
curl -fsSI -H 'Accept: text/html' https://docs.canonry.ai/
curl -fsS https://docs.canonry.ai/llms.txt
```

Check that the first response contains Markdown, the second has HTML content type, and the index links resolve over HTTPS. Roll back by routing traffic to the previous healthy revision.
