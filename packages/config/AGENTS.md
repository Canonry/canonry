# config

## Purpose

Typed environment parsing and managed-run presentation schemas. `loadConfig()` and
`saveConfigPatch()` live in `packages/canonry/src/config.ts`; `loadConfig()`
validates `dashboard.managedSweeps`, `dashboard.managedRunKinds` and `dashboard.managedIntegrationKinds` without
rewriting the dashboard block. The list uses `schedulableRunKindSchema`.

## Key Files

| File | Role |
|------|------|
| `src/index.ts` | `dashboardManagedRunKindsSchema`, `dashboardManagedSweepsSchema`, `getPlatformEnv()`, `getBootstrapEnv()` |
| `src/connect.ts` | `CANONRY_CONNECT_*` settings of the sign-in service (`apps/connect`). |
| `src/mcp-gateway.ts` | Isolated gateway registry and `CANONRY_GATEWAY_*` secret parsing; never reads the instance config. |
| `src/classification.ts` | Independent generative domain-classification provider/model role |
| `src/sentiment.ts` | Private enablement, direct/routed Jev evaluator and readiness |
| `src/seo.ts` | Explicit host funding mode, integer-micro budget caps and discriminated SEO credentials. Stored only in config.yaml; never accepted as a project API argument. |

## Patterns

- **Config source priority**: Environment variables override `config.yaml` values.
- **OpenRouter roles**: `OPENROUTER_API_KEY` / `OPENROUTER_MODEL` are parsed in the bootstrap and platform paths. `classification` selects domain categorization independently of sweep and Aero models. Sentiment uses `sentiment.provider` or `CANONRY_SENTIMENT_PROVIDER`, and `CANONRY_SENTIMENT_MODEL`; direct TypeSafe also accepts `TYPESAFE_MODEL`. Routed sentiment reads the shared OpenRouter credential, never `sentiment.apiKey`. Only the pinned model for the selected sentiment provider is ready.
- **`getBootstrapEnv()`**: never injects a default. An unset model stays undefined and quotas are never read, so a bootstrap rerun keeps saved values. `withBootstrapProviderDefaults()` fills only a new entry's gaps (`BOOTSTRAP_PROVIDER_DEFAULT_MODELS`, `BOOTSTRAP_PROVIDER_DEFAULT_QUOTA`).
- **`loadConfig()`**: Loads config for CLI commands (via `createApiClient()`) and the server. Preserve legacy dashboard fields and their key order; never replace the block with schema parse output. An invalid managed boolean or run-kind list raises a path-qualified `CliError` (exit 1). Missing or blank values leave the opt-in unset.
- **`saveConfigPatch()`**: Merges partial updates into `~/.canonry/config.yaml`.
- **Public URL**: `bootstrapPublicUrlEnvSchema` validates `CANONRY_PUBLIC_URL` before bootstrap writes anything. Bootstrap saves it as `publicUrl` independently of `apiUrl` and preserves it when omitted or blank.
- **Base path**: `CANONRY_BASE_PATH` env var and `basePath` in config.yaml are merged into `apiUrl`.

## Common Mistakes

- **Reading env vars directly instead of using `loadConfig()`** — the config module handles validation and defaults.
- **Storing instance secrets in the database** — instance credentials belong in `~/.canonry/config.yaml`. The independently deployed MCP gateway has its own encrypted credential vault and explicit external encryption key; it never reads instance configuration.

## See Also

- `packages/contracts/src/config-schema.ts` — Zod schemas for config validation
- `packages/canonry/src/client.ts` — `createApiClient()` uses `loadConfig()`
