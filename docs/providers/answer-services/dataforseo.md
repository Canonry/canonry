# DataForSEO

[DataForSEO](https://docs.dataforseo.com/v3/ai_optimization/overview/) asks ChatGPT, Gemini or Google AI Mode your tracked query and returns the answer a logged-out visitor sees. It is one of the [search answer services](../answer-services.md), so everything on that page applies here.

The login saved here is for AI answers only. [SEO data](../../seo-data.md) keeps its own connection, so save the login in both places when you use both.

## Setup

Find your API login and password at [app.dataforseo.com/api-access](https://app.dataforseo.com/api-access). The API password is not the password you sign in with. Save both as one value, `login:password`:

```bash
cnry settings provider dataforseo --api-key 'you@example.com:your-api-password'
cnry settings provider test dataforseo
```

In the dashboard, choose DataForSEO in the **AI Visibility** step of project setup, or open **Settings → Provider connections → Other providers**. `cnry bootstrap` reads `DATAFORSEO_API_KEY` in the same form. The test reads your account details, which is free.

Then name a route wherever you choose engines. Connecting the account changes nothing on its own.

```bash
cnry project update my-site --provider gemini --provider dataforseo:chatgpt
cnry research run my-site --provider dataforseo:aimode --query "best roofer in springfield"
```

## Routes

| Route | DataForSEO endpoint | Longest query |
|---|---|---|
| `dataforseo:chatgpt` | `ai_optimization/chat_gpt/llm_scraper/live/advanced`, with web search on | 2,000 characters |
| `dataforseo:gemini` | `ai_optimization/gemini/llm_scraper/live/advanced` | 2,000 characters |
| `dataforseo:aimode` | `serp/google/ai_mode/live/advanced` | 700 characters |

Each route keeps its own history. `dataforseo:chatgpt` and `cloro:chatgpt` both show ChatGPT, but the two collect answers differently, so their results are never joined.

## What is sent

The query, a country and the language. DataForSEO needs both of the last two: the country is the location's, or the United States when there is none, and the language is always English. A city is stored as `partial`, because only its country is sent.

## What is stored

| DataForSEO response | Stored as |
|---|---|
| `markdown` | The answer |
| `sources` (ChatGPT, Gemini), `references` (Google AI Mode) | Pages used for the answer. They count as cited. |
| `search_results` (ChatGPT) | Pages its search returned. They never count as cited. |
| `fan_out_queries` (ChatGPT) | The searches ChatGPT ran |
| `model` | The model on ChatGPT. Gemini names a mode such as "Fast", which is kept as a tier, not a model. |
| `cost` | The amount charged, as DataForSEO reports it |

The response has no sentiment. Sentiment comes from [your own sentiment setup](../../sentiment.md), which reads these answers like any other.

DataForSEO reports most failures with HTTP 200 and a status code of its own. Those are failed queries, with the reason in plain words for a wrong login, an empty balance, a rate limit or a query that showed no AI answer. Only HTTP 429 is sent again, at most twice. An answer can take up to two minutes.

These requests are limited by the connection's own quota (2 at a time, 10 a minute and 1,000 a day unless you change it), not by the SEO spending limits.

## Not used

LLM Mentions is a stored database of prompts, so it cannot measure your tracked queries. The task-based (queued) methods, brand entities and shopping results are also outside this adapter. The test fixtures follow DataForSEO's documented response shapes; they were not captured from live responses.
