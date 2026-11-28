# Cloro

Add an API key in **Settings → Provider connections → Other providers** or run `cnry settings provider cloro --api-key <key>`. Check the key with `cnry settings provider test cloro`.

Select a route explicitly: `cloro:chatgpt`, `cloro:gemini`, `cloro:aimode`, `cloro:bing-aimode`, or `cloro:meta-ai`. Successful requests use Cloro credits.

Canonry sends the query and country (US by default). ChatGPT requests use Cloro’s web-search mode. For Bing AI Mode, only citation chips count as citations. Meta AI answers as a logged-out visitor: it ends some “best X” product prompts without an answer, and those queries fail.
