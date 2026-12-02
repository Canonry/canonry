# Cloro

Add an API key in **Settings → Provider connections → Other providers** or run `cnry settings provider cloro --api-key <key>`. Check the key with `cnry settings provider test cloro`.

Select a route explicitly: `cloro:chatgpt`, `cloro:gemini`, `cloro:aimode`, `cloro:bing-aimode`, or `cloro:meta-ai`. Successful requests use Cloro credits.

Canonry sends the query and country (US by default). ChatGPT requests use Cloro’s web-search mode. For Bing AI Mode, only citation chips count as citations. Meta AI answers as a logged-out visitor: it ends some “best X” product prompts without an answer. cloro then returns HTTP 500, the same unbilled error it returns when Meta AI is down, so Canonry cannot tell the two apart.

On the `cloro:meta-ai` route, a 500 leaves that query unmeasured and unbilled, and the run keeps the status and cloro’s error code. The 500 does not count toward the sweep’s usual stop after two failed calls in a row. After 5 of these 500s in a row, the sweep stops calling Meta AI for the rest of that run, so an outage cannot use up a large basket. A Meta AI answer resets the count. Timeouts, 429, 503, network errors and the other cloro routes keep the usual handling.
