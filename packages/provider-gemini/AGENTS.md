# provider-gemini

## Purpose

Gemini adapter — implements `ProviderAdapter` for Google's Gemini API using the `googleSearch` grounding tool. Extracts cited domains from grounding metadata.

## Key Files

| File | Role |
|------|------|
| `src/adapter.ts` | Exports `geminiAdapter` — the `ProviderAdapter` object |
| `src/normalize.ts` | Core logic: `validateConfig`, `healthcheck`, `buildTrackedQueryRequest`, `executeTrackedQuery`, `parseTrackedQueryResponse`, `normalizeResult`, `generateText` |
| `src/types.ts` | Gemini-specific config and response types |
| `src/index.ts` | Re-exports public API |

## Patterns

`geminiAdapter` implements `ProviderAdapter` from `@canonry/canonry-contracts`.

- **`validateConfig(config)`** — require an AI Studio API key or Vertex AI project ID, then resolve the model
- **`healthcheck(config, signal?)`** — check connectivity with a short generation request. An abort signal stops the request and retries. It waits at most `GEMINI_HEALTHCHECK_MAX_RATE_LIMIT_WAIT_MS` (5 s) for a rate limit, so a free-tier per-minute limit reports as a rate limit inside the host's 30-second test instead of a timeout; sweeps keep the longer `GEMINI_MAX_RATE_LIMIT_WAIT_MS`.
- **`executeTrackedQuery(input, config)`** — build the request with `buildTrackedQueryRequest`, make the SDK call, and read it with `parseTrackedQueryResponse`
- **`normalizeResult(raw)`** — convert provider-specific response to standard `NormalizedQueryResult`
- **`generateText(prompt, config)`** — general-purpose text generation

The adapter object in `adapter.ts` wires these functions together with metadata (`name`, `displayName`, `mode`, `keyUrl`).

Retrieval status is `used` when tool-result tokens are positive or the first candidate has nonempty search queries or web chunks. Google Search is the only offered tool, so `usageMetadata.toolUsePromptTokenCount` proves retrieval even without grounding metadata or a completed answer. Without search evidence, a completed nonempty answer is `not-used` only with a positive prompt count up to `QUERY_ONLY_PROMPT_TOKEN_LIMIT` (60). Stored Gemini 3.5 and 3.6 responses counted search input as prompt tokens and sometimes omitted grounding metadata. Larger or missing prompt counts stay `unknown`, as do empty or unfinished answers.

Keep `searchQueries` and `usage.searchCount` based on listed queries. The request contract remains `native-auto-v1`. `test/tracked-query-request.test.ts` covers sync, batch parsing, and historical response reconstruction.

- **Answer anchors for competitor auto-aliases.** `extractAnchoredSpans` (`src/anchored-spans.ts`) pairs each grounding support's `segment.text` with the site of every chunk it cites: `web.title` (the source domain), since `web.uri` is a Vertex redirect that is never resolved. Segment offsets are UTF-8 bytes and `startIndex` is omitted when 0, so they are never used to slice. Stored data only.

The model catalog is a recommendation list for general-purpose grounded text answers (`GEMINI_ANSWER_MODELS` in `src/list-models.ts`), shared by fallback metadata and live discovery. Do not infer workflow suitability from `generateContent` alone: specialist robotics, image, audio and computer-use models can expose it. Manual model IDs remain supported; catalog omission does not assert a model lacks grounding.

## Common Mistakes

- Return grounding sources in the shared `GroundingSource` format.
- **Not handling rate limits** — implement retry with exponential backoff for 429 responses.
- **Forgetting to export from `adapter.ts`** — the provider registry imports the adapter object.

## See Also

- `docs/providers/gemini.md` — Gemini-specific API quirks and grounding source behavior
- `docs/providers/README.md` — provider system overview
- `packages/contracts/src/provider.ts` — `ProviderAdapter` interface definition

## Test ownership

Native adapter/SDK wire, credential-file OAuth, endpoint routing, stored-response projection and served identity are owned by `test/base-url.test.ts` and `test/tracked-query-request.test.ts`. `test/embeddings.test.ts` exercises the real SDK with independent HTTP payloads and literal defaults/errors/order. Keep public batch build/parse and historical reparse contracts; constructor internals and injected embedding clients are not production interfaces.
