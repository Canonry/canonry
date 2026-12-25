# Cloro

Add an API key in **Settings → Provider connections → Other providers** or run `cnry settings provider cloro --api-key <key>`. Check the key with `cnry settings provider test cloro`.

Select a route explicitly: `cloro:chatgpt`, `cloro:gemini`, `cloro:aimode`, `cloro:bing-aimode`, or `cloro:meta-ai`. Successful requests use Cloro credits.

Canonry sends the query and country (US by default). ChatGPT requests use Cloro’s web-search mode. For Bing AI Mode, only citation chips count as citations. Meta AI answers as a logged-out visitor, and also returns its search steps: the step labels in `searchSteps` and the pages that the steps found in `searchedPages`. Canonry keeps every searched page as a search result, which is not a citation. A step label or a searched page records retrieval as used. A step label describes what a step did, not the literal query, so Canonry does not keep it as a search query. Canonry does not read Meta AI’s `searchQueries`, which cloro omits since 17 December 2026.

When the engine refuses a prompt, cloro returns HTTP 422 with the code `PROMPT_REFUSED` and charges no credits. Meta AI refuses most English “best X” prompts from a logged-out visitor. ChatGPT refuses some prompts when it withdraws its answer on every attempt, and Bing AI Mode refuses some prompts. A sweep does not retry a refused query. The query stays unmeasured, and the run is partial with cloro’s message. A fill of that run asks for it again; a refusal is free. A refusal is not a provider failure: it does not count toward the sweep’s stop after two failed calls in a row, or toward a fill’s stop, and the next query runs. A 500 is a cloro server error and has the usual handling, as do timeouts, 429, 503 and network errors.
