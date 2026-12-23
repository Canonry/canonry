import { describe, expect, it } from 'vitest'
import {
  classifyProviderErrorMessage,
  classifyProviderErrorMessages,
  dailyLimitMessage,
  engineHoldNote,
  engineStillAnswers,
  extractProviderHttpStatus,
  isCanonryDailyLimit,
  isProviderAccountFailure,
  mostActionableProviderErrorCode,
  providerErrorCodeSchema,
  providerFailureRemedy,
  type ProviderErrorCode,
} from '../src/provider-errors.js'

describe('extractProviderHttpStatus', () => {
  it('reads the status the OpenAI and Anthropic SDKs lead their message with', () => {
    expect(extractProviderHttpStatus('[provider-openai] 429 Rate limit reached for gpt-5')).toBe(429)
    expect(extractProviderHttpStatus('[provider-claude] 529 {"type":"error"}')).toBe(529)
  })

  it('reads a status embedded in a JSON body or a status phrase', () => {
    expect(extractProviderHttpStatus('[provider-gemini] {"error":{"code":503,"message":"UNAVAILABLE"}}')).toBe(503)
    expect(extractProviderHttpStatus('[provider-gemini] got status: 500 Internal Server Error')).toBe(500)
    expect(extractProviderHttpStatus('request failed with HTTP 404')).toBe(404)
  })

  it('does not guess when no status is present', () => {
    expect(extractProviderHttpStatus('[provider-local] fetch failed')).toBeUndefined()
    expect(extractProviderHttpStatus('query 2048 tokens over limit')).toBeUndefined()
  })
})

describe('classifyProviderErrorMessage', () => {
  it('buckets a provider-side outage as PROVIDER_UNAVAILABLE, not UNKNOWN', () => {
    expect(classifyProviderErrorMessage('[provider-claude] 529 {"error":{"type":"overloaded_error"}}')).toBe('PROVIDER_UNAVAILABLE')
    expect(classifyProviderErrorMessage('[provider-gemini] {"error":{"code":503}}')).toBe('PROVIDER_UNAVAILABLE')
    expect(classifyProviderErrorMessage('[provider-openai] 502 Bad Gateway')).toBe('PROVIDER_UNAVAILABLE')
  })

  it('does not count a 503 as a local network failure', () => {
    expect(classifyProviderErrorMessage('503 Service Unavailable: network upstream')).toBe('PROVIDER_UNAVAILABLE')
  })

  it('buckets an account out of credit as PROVIDER_BILLING, not a rate limit or UNKNOWN', () => {
    expect(classifyProviderErrorMessage(
      '[provider-claude] 400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}',
    )).toBe('PROVIDER_BILLING')
    expect(classifyProviderErrorMessage(
      '[provider-openai] 429 You exceeded your current quota, please check your plan and billing details.',
    )).toBe('PROVIDER_BILLING')
    expect(classifyProviderErrorMessage('[provider-gemini] got status: 402 Payment Required')).toBe('PROVIDER_BILLING')
    expect(classifyProviderErrorMessage('[provider-perplexity] {"error":{"type":"insufficient_quota"}}')).toBe('PROVIDER_BILLING')
  })

  it("reads Gemini's 400 for a bad or expired key as PROVIDER_AUTH", () => {
    const body = (message: string, reason: string) => `[provider-gemini] ${JSON.stringify({
      error: { code: 400, message, status: 'INVALID_ARGUMENT', details: [{ reason }] },
    })}`
    expect(classifyProviderErrorMessage(body('API key not valid. Please pass a valid API key.', 'API_KEY_INVALID'))).toBe('PROVIDER_AUTH')
    expect(classifyProviderErrorMessage(body('API key expired. Please renew the API key.', 'API_KEY_INVALID'))).toBe('PROVIDER_AUTH')
  })

  it('never reads a count in the text as an HTTP status', () => {
    // Canonry's own messages carry counts; only a written status is one.
    expect(classifyProviderErrorMessage('Daily quota exceeded for openai: 401 queries used today, limit is 500.')).toBe('RATE_LIMITED')
    expect(classifyProviderErrorMessage('No perplexity provider was available to this worker, so 403 expected measurement(s) did not run.')).toBe('UNKNOWN')
    expect(classifyProviderErrorMessage('Batch answers not recorded: 402 of 900. First: canceled')).toBe('UNKNOWN')
    expect(classifyProviderErrorMessage('Expected measurements not run yet: 503.')).toBe('UNKNOWN')
  })

  it("keeps Gemini's quota-worded rate limits as RATE_LIMITED", () => {
    const geminiRateLimit = JSON.stringify({
      error: { code: 429, message: 'You exceeded your current quota, please check your plan and billing details.', status: 'RESOURCE_EXHAUSTED' },
    })
    expect(classifyProviderErrorMessage(`[provider-gemini] ${geminiRateLimit}`)).toBe('RATE_LIMITED')
  })

  it("buckets the SDKs' bare connection failure as NETWORK, not UNKNOWN", () => {
    // OpenAI-compatible SDK (a `local` provider) pointed at a closed port: the
    // ECONNREFUSED is only on the error's cause, never in its message.
    expect(classifyProviderErrorMessage('[provider-local] Connection error.')).toBe('NETWORK')
    expect(classifyProviderErrorMessage('[provider-claude] APIConnectionError: Connection error.')).toBe('NETWORK')
    expect(classifyProviderErrorMessage('[provider-openai] connect EHOSTUNREACH 10.0.0.5:443')).toBe('NETWORK')
    // The SDKs' timeout subclass keeps its own bucket.
    expect(classifyProviderErrorMessage('[provider-openai] Request timed out.')).toBe('TIMEOUT')
    expect(classifyProviderErrorMessages(['[provider-local] Connection error.', 'weird'])).toBe('NETWORK')
  })

  // Adapter-shaped texts: OpenRouter's own prefix, the SDKs' leading status, and the JSON bodies Gemini and Claude keep.
  const openrouter = (status: number, detail?: string) => `OpenRouter request failed (HTTP ${status})${detail ? `: ${detail}` : ''}`
  const gemini = (message: string) => `[provider-gemini] ${JSON.stringify({ error: { code: 404, message, status: 'NOT_FOUND' } })}`
  const claude = (message: string) => `[provider-claude] 404 ${JSON.stringify({ type: 'error', error: { type: 'not_found_error', message }, request_id: 'req_1' })}`

  it('reads a missing model from what the provider says about the model, never from a 404 alone', () => {
    for (const message of [
      // OpenRouter: retired, nothing left that can do what a check asks, or ruled out by the account's settings.
      openrouter(404, 'vendor/model-a is no longer available on OpenRouter: no provider serves this model anymore. See available models at https://openrouter.ai/models'),
      openrouter(404, 'Grok 4 is deprecated. xAI recommends switching to Grok 4.3 (https://openrouter.ai/x-ai/grok-4.3)'),
      openrouter(404, 'No endpoints found that support tool use. To learn more about provider routing, visit: https://openrouter.ai/docs/guides/routing/provider-selection'),
      openrouter(404, '0 endpoints out of 3 requested are available matching your guardrail restrictions and data policy.'),
      openrouter(404, 'This model is unavailable for free. The paid version is available now - use this slug instead: acme/gpt-x'),
      openrouter(404, 'Provider returned error'),
      openrouter(404, 'All providers have been ignored. To change your default ignored providers, visit: https://openrouter.ai/settings/preferences'),
      openrouter(400, 'vendor/model-a is not a valid model ID'),
      // The same service behind a gateway or Aero. A model's name can hold a word a later rule looks for.
      '404 No endpoints found for vendor/parse-1.',
      '404 vendor/network-1 is no longer available on OpenRouter: no provider serves this model anymore.',
      '[provider-local] 404 model "timeout-7b" not found',
      '[provider-openai] 404 The model `gpt-x` does not exist or you do not have access to it.',
      '[provider-openai] 404 The model `gpt-x` has been deprecated, learn more here: https://platform.openai.com/docs/deprecations',
      gemini('models/gemini-x is not found for API version v1beta, or is not supported for generateContent. Call ListModels to see the list of available models.'),
      gemini('This model models/gemini-x is no longer available to new users. Please update your code to use a newer model.'),
      gemini('Publisher Model `projects/acme/locations/global/publishers/google/models/gemini-x` was not found or your project does not have access to it.'),
      claude('model: claude-x'),
      claude('model: claude-x was not found. It was retired on 2026-11-30.'),
      '[provider-claude] not_found_error: model: claude-x',
      "[provider-perplexity] 400 Invalid model 'sonar-x'. Permitted models can be found in the documentation.",
      '[provider-perplexity] 400 model not supported',
      '[provider-local] 404 model "llama3" not found, try pulling it first',
      "[provider-local] 400 The requested model 'llama3' is not available for this API key, or the model name is invalid.",
      '[provider-local] 400 Invalid model name passed in model=llama3. Call `/v1/models` to view available models for your key.',
      '[provider-local] 400 Invalid model identifier "llama3". Please specify a valid downloaded model.',
      '[provider-local] 400 Unknown Model, please check the model code.',
      '[provider-local] 400 Model Not Exist',
      '[provider-local] 400 The model `llama3` has been decommissioned and is no longer supported.',
      '[provider-local] 400 invalid model ID',
      '[provider-local] 400 Invalid model: llama3',
      // A link in the body, or a word in the model's name, is not about the address.
      `[provider-gemini] ${JSON.stringify({ error: { code: 404, message: 'models/gemini-x is not found for API version v1beta.', details: [{ links: [{ url: 'https://ai.google.dev' }] }] } })}`,
      openrouter(404, 'No endpoints found for vendor/route.'),
      openrouter(404, 'route-1 is no longer available on OpenRouter: no provider serves this model anymore.'),
    ]) expect(classifyProviderErrorMessage(message), message).toBe('MODEL_UNAVAILABLE')

    // A wrong address answers 404 too, and says nothing about the model.
    for (const message of [
      openrouter(404),
      openrouter(404, 'Not Found'),
      openrouter(404, 'Unknown endpoint: POST /v1/v1/chat/completions'),
      openrouter(404, 'Path "/v1/v1/chat/completions" not found. Available endpoints: /v1/chat/completions, /v1/models'),
      '[provider-openai] 404 Invalid URL (POST /v1/responsess)',
      claude('Not found'),
      '[provider-local] 404 404 page not found',
      '[provider-local] 404 status code (no body)',
      '[provider-local] 404 {"detail":"Not Found"}',
      '[provider-local] 404 The model endpoint was not found.',
      '[provider-local] 404 unknown model endpoint',
      openrouter(404, 'No route found for POST /chat/completions. This gateway serves models at /v1/models.'),
      openrouter(404, 'Route not found. Configure a provider first.'),
      openrouter(404, 'Cannot POST /chat/completions. The models API lives under /v1.'),
      openrouter(404, 'Cannot GET /models/list. Those models are not found here.'),
      openrouter(404, 'Nothing is served at this URL. List the models at /v1/models.'),
      openrouter(404, 'Unknown request URI. Models are listed under /v1.'),
      // The model is only a part of the address here.
      '[provider-gemini] 404 The requested URL /v1beta9/models/gemini-x:generateContent was not found on this server.',
      // A web page, whatever it says, is not the engine's API.
      '[provider-local] 404 <!DOCTYPE html><html><head><title>Model not found</title></head><body>Model not found</body></html>',
    ]) expect(classifyProviderErrorMessage(message), message).toBe('UNKNOWN')

    // OpenRouter's other refusals name a model or its provider too.
    expect(classifyProviderErrorMessage(openrouter(400, 'Provider returned error'))).toBe('UNKNOWN')

    // The same words under a status that names another cause keep that cause, and so does a refusal of the model.
    for (const detail of ['No endpoints found for vendor/model-a.', 'You do not have access to this model on the free tier.']) {
      expect([402, 429, 503].map(status => classifyProviderErrorMessage(openrouter(status, detail))), detail)
        .toEqual(['PROVIDER_BILLING', 'RATE_LIMITED', 'PROVIDER_UNAVAILABLE'])
    }
  })

  it('reads a refusal of the model alone as a missing model, and a refusal of the key or the account as PROVIDER_AUTH', () => {
    for (const message of [
      '[provider-openai] 403 Project `proj_x` does not have access to model `gpt-x`',
      "[provider-openai] 403 You don't have access to the model `gpt-x`.",
      '[provider-openai] 403 Your organization must be verified to use the model `gpt-x`. Please go to: https://platform.openai.com/settings/organization/general and click on Verify Organization.',
      // LiteLLM, the usual gateway, refuses a model outside the key's own list with a 401.
      "[provider-openai] 401 key not allowed to access model. This key can only access models=['gpt-y']. Tried to access gpt-x",
      '[provider-openai] 403 You are not allowed to sample from this model',
      '[provider-openai] 403 You don’t have access to this model.',
      '[provider-openai] 403 You do not have access to the requested model.',
      '[provider-openai] 403 You are not allowed to use this model.',
      // The words of a missing model mean the same under a 403: the key itself works.
      '[provider-openai] 403 The model `gpt-x` does not exist or you do not have access to it.',
      openrouter(403, 'This model is not available in your region.'),
    ]) expect(classifyProviderErrorMessage(message), message).toBe('MODEL_UNAVAILABLE')

    for (const message of [
      '[provider-openai] 401 Incorrect API key provided: sk-x. You can find your API key at https://platform.openai.com/account/api-keys.',
      // Words about the key win, whatever else the message names.
      '[provider-openai] 401 Invalid API key. The model `gpt-x` does not exist or you do not have access to it.',
      '[provider-openai] 403 Country, region, or territory not supported',
      '[provider-openai] 403 You do not have access to this organization.',
      '[provider-claude] 403 {"type":"error","error":{"type":"permission_error","message":"Your API key does not have permission to use the specified resource."}}',
      '[provider-gemini] {"error":{"code":403,"message":"Generative Language API has not been used in project 1 before or it is disabled.","status":"PERMISSION_DENIED"}}',
    ]) expect(classifyProviderErrorMessage(message), message).toBe('PROVIDER_AUTH')
  })

  it('still prefers auth and rate limits', () => {
    expect(classifyProviderErrorMessage('[provider-openai] 401 Incorrect API key provided')).toBe('PROVIDER_AUTH')
    expect(classifyProviderErrorMessage('[provider-openai] 429 Too Many Requests')).toBe('RATE_LIMITED')
    expect(classifyProviderErrorMessages(['503 Service Unavailable', '401 Unauthorized'])).toBe('PROVIDER_AUTH')
    expect(classifyProviderErrorMessages(['402 Payment Required', '401 Unauthorized'])).toBe('PROVIDER_AUTH')
    expect(classifyProviderErrorMessages(['429 Too Many Requests', '402 Payment Required'])).toBe('PROVIDER_BILLING')
    expect(classifyProviderErrorMessages(['503 Service Unavailable', 'weird'])).toBe('PROVIDER_UNAVAILABLE')
  })
})

describe('mostActionableProviderErrorCode', () => {
  it('ranks account failures first and falls back to UNKNOWN', () => {
    expect(mostActionableProviderErrorCode(['NETWORK', 'PROVIDER_BILLING', 'RATE_LIMITED'])).toBe('PROVIDER_BILLING')
    expect(mostActionableProviderErrorCode(['PROVIDER_BILLING', 'PROVIDER_AUTH'])).toBe('PROVIDER_AUTH')
    // Another model fixes it, but not on an account that is refused; a rate limit passes by itself.
    expect(mostActionableProviderErrorCode(['MODEL_UNAVAILABLE', 'PROVIDER_BILLING'])).toBe('PROVIDER_BILLING')
    expect(mostActionableProviderErrorCode(['RATE_LIMITED', 'MODEL_UNAVAILABLE'])).toBe('MODEL_UNAVAILABLE')
    expect(mostActionableProviderErrorCode(['TIMEOUT', 'NETWORK'])).toBe('TIMEOUT')
    // Every kind is ranked, so none is reported as UNKNOWN.
    expect(providerErrorCodeSchema.options.map(code => mostActionableProviderErrorCode([code]))).toEqual(providerErrorCodeSchema.options)
    expect(mostActionableProviderErrorCode([])).toBe('UNKNOWN')
    // Only these two count toward holding a whole connection back. A missing model must not: the connection's other models still answer.
    expect(providerErrorCodeSchema.options.filter(isProviderAccountFailure)).toEqual(['PROVIDER_AUTH', 'PROVIDER_BILLING'])
  })
})

describe('providerFailureRemedy', () => {
  const remedy = (code: ProviderErrorCode | null | undefined, engine: string, more: { skipped?: boolean; answers?: number; heldUntil?: string } = {}, retry?: 'check' | 'fill' | 'none') =>
    providerFailureRemedy({ code, message: 'the engine message', ...more }, engine, retry)

  it('names the step an operator takes for each failure kind, with the engine in it', () => {
    expect(remedy('PROVIDER_BILLING', 'OpenRouter')).toBe('Your OpenRouter account is out of credit. Add credit at OpenRouter, then run the check again.')
    expect(remedy('PROVIDER_AUTH', 'Gemini')).toBe('Gemini rejected its key or denied access. Save a working key for Gemini, then run the check again.')
    expect(remedy('MODEL_UNAVAILABLE', 'OpenRouter')).toBe('OpenRouter cannot run the chosen model. Choose another model, then run the check again.')
    expect(remedy('RATE_LIMITED', 'OpenAI')).toBe('OpenAI limited the requests. Wait a few minutes, then run the check again.')
    expect(remedy('PROVIDER_UNAVAILABLE', 'Claude')).toBe('Claude was unavailable. Run the check again later.')
    // A run lists an engine after its first failed query, so none of these may claim the engine answered nothing.
    expect(remedy('NETWORK', 'Local')).toBe("Canonry could not reach Local, or lost the connection. Check the network and the engine's endpoint, then run the check again.")
    expect(remedy('TIMEOUT', 'Gemini')).toBe("Gemini did not answer in time. Run the check again. If it keeps failing, check the engine's endpoint.")
  })

  it('leaves the advice to a message that already gives it: an engine the check skipped, and Canonry\'s own daily limit', () => {
    // Running the check again would only skip it again.
    expect(remedy('PROVIDER_BILLING', 'OpenAI', { skipped: true })).toBeNull()

    const limit = (work: 'run' | 'fill', used: number, needed: number) => dailyLimitMessage({ engine: 'openai', used, limit: 500, needed, work })
    expect(limit('run', 480, 30)).toBe("Daily quota exceeded for openai: 480 queries used today, limit is 500. This run needs 30 more. Allow more requests per day in the engine's settings, or run again after midnight UTC.")
    expect(limit('fill', 480, 30)).toBe("Daily quota exceeded for openai: 480 queries used today, limit is 500. This fill needs 30 more. Allow more requests per day in the engine's settings, or fill again after midnight UTC.")
    // A whole day's limit fits work of exactly its size, and never more than that.
    expect(limit('run', 1, 500)).toContain('or run again after midnight UTC.')
    expect(limit('run', 0, 501)).toBe("Daily quota exceeded for openai: 0 queries used today, limit is 500. This run needs 501 more. Allow more requests per day in the engine's settings.")
    expect(classifyProviderErrorMessage(limit('run', 480, 30))).toBe('RATE_LIMITED')
    expect(providerFailureRemedy({ code: 'RATE_LIMITED', message: limit('run', 480, 30) }, 'OpenAI')).toBeNull()
    // Found beside another run's reason too, and never in a provider's own words.
    expect(isCanonryDailyLimit(`Server restarted while run was in progress • ${limit('run', 480, 30)}`)).toBe(true)
    expect(isCanonryDailyLimit('Daily quota exceeded for this project.')).toBe(false)
    expect(isCanonryDailyLimit('429 Daily quota exceeded for gpt-x: 480 queries used today, limit is 500.')).toBe(false)
  })

  it('never calls a key rejected, or a connection in need of repair, when the engine answered other queries', () => {
    expect(remedy('PROVIDER_AUTH', 'OpenRouter', { answers: 19 })).toBe('OpenRouter refused some requests but answered others. Read the engine message for the cause.')
    expect(remedy('PROVIDER_AUTH', 'OpenRouter', { answers: 0 })).toBe(remedy('PROVIDER_AUTH', 'OpenRouter'))
    // Unless its words are about the key or account, which stopped working after those answers.
    const after = (message: string) => ({ message, answers: 19, stillAnswers: engineStillAnswers({ code: classifyProviderErrorMessage(message), message, answers: 19 }) })
    // Gemini's are stored without the status their JSON body carried.
    const keyMessages = [
      '401 Unauthorized', 'API key expired. Please renew the API key.', 'Request had invalid authentication credentials. Expected OAuth 2 access token.',
      // So does whatever else ends every request, with any status.
      'Your API key was reported as leaked. Please use another API key.', `Permission denied: Consumer 'api_key:${'x'.repeat(39)}' has been suspended.`,
      'OpenRouter request failed (HTTP 403): Key limit exceeded (total limit). Manage it using https://openrouter.ai/settings/keys',
      '400 {"type":"error","error":{"type":"invalid_request_error","message":"This organization has been disabled."}}',
      '403 Your account has been deactivated.', '403 This key has been revoked.',
    ]
    for (const message of keyMessages) {
      expect(after(message), message).toMatchObject({ stillAnswers: false })
      expect(providerFailureRemedy({ code: 'PROVIDER_AUTH', message, answers: 19 }, 'OpenAI')).toBe(remedy('PROVIDER_AUTH', 'OpenAI'))
    }
    // Or about one request, even where they name a limit or repeat what was asked.
    const oneRequest = [
      '[provider-openai] 403 Your request was rejected by our safety system.', '403 Topic limit exceeded', '403 We cannot discuss an account that is suspended.',
      '403 Blocked by guardrail: "what happens after my license has been suspended"', '403 We give no account advice. You asked: "my license has been suspended"',
    ]
    expect(oneRequest.map(message => after(message))).toEqual(oneRequest.map(message => ({ message, answers: 19, stillAnswers: true })))
    // A key that is only too fast works again in a minute.
    const tooFast = '429 API key limit exceeded: 60 requests per minute'
    expect(classifyProviderErrorMessage(tooFast)).toBe('RATE_LIMITED')
    expect(after(tooFast)).toMatchObject({ stillAnswers: true })
    // Nor does an engine that used up Canonry's own daily limit answer more today.
    expect(after(dailyLimitMessage({ engine: 'openai', used: 480, limit: 500, needed: 30, work: 'fill' }))).toMatchObject({ stillAnswers: false })

    const answers = (code: ProviderErrorCode | null, more: { skipped?: boolean; answers?: number }) => engineStillAnswers({ code, message: 'It failed', ...more })
    expect(providerErrorCodeSchema.options.filter(code => !answers(code, { answers: 19 }))).toEqual(['PROVIDER_BILLING', 'MODEL_UNAVAILABLE'])
    expect(answers(null, { answers: 1 })).toBe(true)
    expect(answers('TIMEOUT', { answers: 0 })).toBe(false)
    // An older server does not say, so the connection may be the problem.
    expect(answers('TIMEOUT', {})).toBe(false)
    expect(answers('TIMEOUT', { answers: 19, skipped: true })).toBe(false)
  })

  it('names the way to get the failed answers: only the missing ones where they can be filled, and none where someone else runs the checks', () => {
    const each = (retry: 'fill' | 'none') => ['PROVIDER_BILLING', 'RATE_LIMITED', 'PROVIDER_UNAVAILABLE', 'NETWORK', 'TIMEOUT', 'MODEL_UNAVAILABLE'].map(code => remedy(code as ProviderErrorCode, 'OpenAI', {}, retry))
    expect(each('fill')).toEqual([
      'Your OpenAI account is out of credit. Add credit at OpenAI, then fill in the missing answers.',
      'OpenAI limited the requests. Wait a few minutes, then fill in the missing answers.',
      'OpenAI was unavailable. Fill in the missing answers later.',
      "Canonry could not reach OpenAI, or lost the connection. Check the network and the engine's endpoint, then fill in the missing answers.",
      "OpenAI did not answer in time. Fill in the missing answers. If it keeps failing, check the engine's endpoint.",
      // The missing answers belong to the old model, so another one needs a check of its own.
      'OpenAI cannot run the chosen model. Choose another model, then run the check again.',
    ])
    expect(each('none')).toEqual([
      'Your OpenAI account is out of credit. Add credit at OpenAI.',
      'OpenAI limited the requests. Wait a few minutes.',
      'OpenAI was unavailable.',
      "Canonry could not reach OpenAI, or lost the connection. Check the network and the engine's endpoint.",
      "OpenAI did not answer in time. If it keeps failing, check the engine's endpoint.",
      'OpenAI cannot run the chosen model. Choose another model.',
    ])
  })

  it('asks for no new check while it would leave the engine out, and says until when', () => {
    const until = '2026-12-23T14:05:00.000Z'
    const held = { heldUntil: until }
    const noCredit = 'Your OpenAI account is out of credit. Add credit at OpenAI'
    expect(remedy('PROVIDER_BILLING', 'OpenAI', held)).toBe(`${noCredit}.`)
    // A fill asks it all the same.
    expect(remedy('PROVIDER_BILLING', 'OpenAI', held, 'fill')).toBe(`${noCredit}, then fill in the missing answers.`)

    const note = (more: { message?: string; heldUntil?: string | null }, retry: 'check' | 'fill' | 'none' = 'check', when?: (iso: string) => string) =>
      engineHoldNote({ code: 'PROVIDER_BILLING', message: 'No credit', ...more }, retry, when)
    expect(note(held)).toBe(`Checks leave it out until ${until}, or until a new key, model or endpoint is saved in its settings.`)
    expect(note(held, 'none', () => 'tomorrow')).toBe('Checks leave it out until tomorrow, or until a new key, model or endpoint is saved in its settings.')
    expect(note(held, 'fill')).toBeNull()
    // The stored text of an engine the check skipped gives the time, unless a later failure moved it.
    expect(note({ ...held, message: `Not called. It is called again after ${until}.` })).toBeNull()
    expect(note({ ...held, message: 'Not called. It is called again after 2026-12-22T14:05:00.000Z.' })).toContain(until)
    expect(note({ heldUntil: null })).toBeNull()
    // An older server does not say.
    expect(note({})).toBeNull()
  })

  it('names a next step for an unclassified failure, and none for a parse error, an error stored without a kind or a kind from a newer server', () => {
    expect(remedy('UNKNOWN', 'Gemini')).toBe('Answers from Gemini are missing. Read the engine message for the cause, or try another engine.')
    expect(remedy('PARSE_ERROR', 'Gemini')).toBeNull()
    expect(remedy(null, 'Gemini')).toBeNull()
    expect(remedy(undefined, 'Gemini')).toBeNull()
    expect(remedy('REGION_BLOCKED' as ProviderErrorCode, 'Gemini')).toBeNull()
  })

  it('answers for every failure kind the classifier can produce', () => {
    for (const code of providerErrorCodeSchema.options) {
      const sentence = remedy(code, 'Gemini')
      expect(sentence === null || sentence.includes('Gemini'), code).toBe(true)
    }
  })
})
