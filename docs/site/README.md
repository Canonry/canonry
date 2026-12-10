# Canonry Open Source docs

[Open source docs](../../.github/workflows/docs.yml) builds the site in this repository. No second repository, cloud service account or npm publication is required.

## Launch with GitHub Pages

1. Verify ownership of the domain in GitHub. In [Settings → Pages](https://github.com/Canonry/canonry/settings/pages) select **GitHub Actions** as the source, set **Custom domain** to `docs.canonry.ai` and save. Keep the site at the root of this subdomain. The generated links assume that root.
2. After GitHub accepts the domain, create a DNS CNAME named `docs` targeting `canonry.github.io`. Leave the apex and other subdomains alone. Wait for DNS and certificate provisioning, then enable **Enforce HTTPS**. [GitHub's setup instructions](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site).
3. Merge the reviewed change. If Pages was configured after the merge, run **Open source docs** on `main` from [Actions](https://github.com/Canonry/canonry/actions/workflows/docs.yml). Confirm the **Publish static documentation** step ran. A successful build can skip publication if the domain is missing or main has moved.
4. Verify the directory, an explicit Markdown page and a nested browser page over HTTPS.

```bash
curl -fsS https://docs.canonry.ai/directory.json | jq '.pages | length'
curl -fsS https://docs.canonry.ai/providers/cloro.md
curl -fsSI https://docs.canonry.ai/cli/project/
```

### Build and deployment rules

| Event | Revision and coverage | Result |
| --- | --- | --- |
| Pull request | Merge commit, newer commits replace older builds | Generate preview artifacts only |
| Push to main or manual run on main | Current main, Pages uses Actions and matches the custom domain | Publish the generated Pages artifact |
| Failed build, stale revision, wrong domain or other branch | No matching release | Keep the existing deployment |

Deployments are serialized. Only the deploy job can publish to Pages and it never checks out or executes project code. Restrict the `github-pages` environment to main. To roll back, revert the unwanted change on main. The owner runs response tests locally under the repo change policy. Other builds run the tests in CI before upload. Each build checks directory coverage.

## Find a page

Use `/directory/` for the grouped directory, `/directory.json` for machine-readable URLs, or `/llms.txt` for a compact Markdown index. JSON entries have a title, section, canonical URL, explicit Markdown URL and source link. The version identifies the source package, which can be newer than npm. CI records the checkout revision. Local builds without `GITHUB_SHA` have a null revision.

Pages serves static files. Each guide has an HTML directory and a sibling Markdown file. For example, `/cli/project/` and `/cli/project.md`. Use `/index.md` for the home page. No JavaScript or authentication is required.

## Optional same-URL Markdown

GitHub Pages alone cannot switch responses by client. To get Markdown from plain `curl https://docs.canonry.ai/cli` while browsers get HTML, use a routing layer in front of Pages. [edge.mjs](edge.mjs) is an optional standalone Cloudflare Worker for a zone already using Cloudflare. After verifying the Pages origin and TLS, attach it as a [Worker route](https://developers.cloudflare.com/workers/configuration/routing/routes/) on the proxied hostname `docs.canonry.ai/*`. Keep the GitHub Pages CNAME as the origin. Do not cache the negotiated response by URL alone. Check certificate renewal if proxying. The workflow does not provision Cloudflare or change DNS.

| Request | Local server or optional Worker | Direct Pages |
| --- | --- | --- |
| Browser navigation | HTML | HTML |
| Plain curl or preferred text/markdown | Markdown | Use the explicit .md URL |
| Explicit .md | Markdown | Markdown file |

## Local development

Install dependencies from the root with the pinned pnpm and frozen lockfile. In `docs/site` run `npm ci --ignore-scripts`, `npm test` and `npm start`. Open http://localhost:8080. Set `PORT` to change the listener. To check plain static hosting run `python3 -m http.server 8000 --bind 127.0.0.1 --directory dist`.

The downloadable `canonry-docs-<sha>-<attempt>` preview artifact includes the build and the local server. Extract a trusted build and run `node serve.mjs`. Only generated public files go to Pages. Add guides to `guides.mjs`. Commands, operations and tools come from the product registries at build time.
