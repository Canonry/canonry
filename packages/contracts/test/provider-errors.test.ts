import { describe, expect, it } from 'vitest'
import {
  classifyProviderErrorMessage,
  classifyProviderErrorMessages,
  extractProviderHttpStatus,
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
      // The model is only a part of the address here.
      '[provider-gemini] 404 The requested URL /v1beta9/models/gemini-x:generateContent was not found on this server.',
      // A web page, whatever it says, is not the engine's API.
      '[provider-local] 404 <!DOCTYPE html><html><head><title>Model not found</title></head><body>Model not found</body></html>',
    ]) expect(classifyProviderErrorMessage(message), message).toBe('UNKNOWN')

    // OpenRouter's other refusals name a model or its provider too.
    expect(classifyProviderErrorMessage(openrouter(400, 'Provider returned error'))).toBe('UNKNOWN')

    // The same words under a status that names another cause keep that cause.
    expect([402, 403, 429, 503].map(status => classifyProviderErrorMessage(openrouter(status, 'No endpoints found for vendor/model-a.'))))
      .toEqual(['PROVIDER_BILLING', 'PROVIDER_AUTH', 'RATE_LIMITED', 'PROVIDER_UNAVAILABLE'])
  })

  it('reads a refusal of the model alone as a missing model, and a refusal of the key or the account as PROVIDER_AUTH', () => {
    for (const message of [
      '[provider-openai] 403 Project `proj_x` does not have access to model `gpt-x`',
      "[provider-openai] 403 You don't have access to the model `gpt-x`.",
      '[provider-openai] 403 Your organization must be verified to use the model `gpt-x`. Please go to: https://platform.openai.com/settings/organization/general and click on Verify Organization.',
      // LiteLLM, the usual gateway, refuses a model outside the key's own list with a 401.
      "[provider-openai] 401 key not allowed to access model. This key can only access models=['gpt-y']. Tried to access gpt-x",
    ]) expect(classifyProviderErrorMessage(message), message).toBe('MODEL_UNAVAILABLE')

    for (const message of [
      '[provider-openai] 401 Incorrect API key provided: sk-x. You can find your API key at https://platform.openai.com/account/api-keys.',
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
  const remedy = (code: ProviderErrorCode | null | undefined, engine: string, message = 'the engine message') => providerFailureRemedy({ code, message }, engine)

  it('names the step an operator takes for each failure kind, with the engine in it', () => {
    expect(remedy('PROVIDER_BILLING', 'OpenRouter')).toBe('Your OpenRouter account is out of credit. Add credit at OpenRouter, then run the check again.')
    expect(remedy('PROVIDER_AUTH', 'Gemini')).toBe('Gemini rejected its key or denied access. Save a working key for Gemini, then run the check again.')
    expect(remedy('MODEL_UNAVAILABLE', 'OpenRouter')).toBe('OpenRouter cannot run the chosen model. Choose another model, then run the check again.')
    expect(remedy('RATE_LIMITED', 'OpenAI', '429 Too Many Requests')).toBe('OpenAI limited the requests. Wait a few minutes, then run the check again.')
    // Canonry's own limit, which waiting a few minutes does not lift: the provider was never called.
    expect(remedy('RATE_LIMITED', 'OpenAI', 'Daily quota exceeded for openai: 480 queries used today, limit is 500. This fill needs 30 more.'))
      .toBe("Canonry's daily limit for OpenAI is used up. Allow more requests per day in the engine's settings, or run the check again after midnight UTC.")
    expect(remedy('PROVIDER_UNAVAILABLE', 'Claude')).toBe('Claude was unavailable. Run the check again later.')
    expect(remedy('NETWORK', 'Local')).toBe("Canonry could not reach Local. Check the network and the engine's endpoint, then run the check again.")
    expect(remedy('TIMEOUT', 'Local')).toBe(remedy('NETWORK', 'Local'))
  })

  it('names a next step for an unclassified failure, and none for a parse error, an error stored without a kind or a kind from a newer server', () => {
    expect(remedy('UNKNOWN', 'Gemini')).toBe('The Gemini check failed. Read the engine message for the cause, or try another engine.')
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
