import type { AnswerServiceDefinition } from '../../core/types.js'
import { cloroDescriptor } from './descriptor.js'
import { cloroErrorMessage, parseCloroMonitorResponse } from './parse.js'
import { buildCloroMonitorRequest } from './request.js'

/** cloro monitor endpoints. Docs: docs/providers/answer-services/cloro.md. */
export const cloroMonitorService: AnswerServiceDefinition = {
  descriptor: cloroDescriptor,
  buildRequest: buildCloroMonitorRequest,
  parseResponse: parseCloroMonitorResponse,
  errorMessage: cloroErrorMessage,
  // A 422 is `PROMPT_REFUSED`: the engine refused the prompt. cloro stops at
  // the first attempt and charges no credits. Meta AI refuses most English
  // "best X" prompts from a logged-out visitor. ChatGPT and Bing AI Mode
  // refuse some prompts.
  isPromptRefusal: status => status === 422,
}
