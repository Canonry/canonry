import type { AnswerServiceDefinition } from '../../core/types.js'
import { CLORO_META_AI_MAX_500_IN_A_ROW, cloroDescriptor } from './descriptor.js'
import { cloroErrorMessage, parseCloroMonitorResponse } from './parse.js'
import { buildCloroMonitorRequest } from './request.js'

/** cloro monitor endpoints. Docs: docs/providers/answer-services/cloro.md. */
export const cloroMonitorService: AnswerServiceDefinition = {
  descriptor: cloroDescriptor,
  buildRequest: buildCloroMonitorRequest,
  parseResponse: parseCloroMonitorResponse,
  errorMessage: cloroErrorMessage,
  ambiguousFailureLimit: (status, profile) => profile.id === 'meta-ai' && status === 500 ? CLORO_META_AI_MAX_500_IN_A_ROW : null,
}
