import type { AnswerServiceDefinition } from '../../core/types.js'
import { dataForSeoDescriptor } from './descriptor.js'
import { dataForSeoErrorMessage, dataForSeoKeyCheckProblem, parseDataForSeoResponse } from './parse.js'
import { buildDataForSeoRequest } from './request.js'

/** DataForSEO live answers. Docs: docs/providers/answer-services/dataforseo.md. */
export const dataForSeoAnswerService: AnswerServiceDefinition = {
  descriptor: dataForSeoDescriptor,
  buildRequest: buildDataForSeoRequest,
  parseResponse: parseDataForSeoResponse,
  errorMessage: dataForSeoErrorMessage,
  keyCheckProblem: dataForSeoKeyCheckProblem,
}
