import { parentPort, workerData } from 'node:worker_threads'
import { AppError, describeError, internalError, notFound } from '@canonry/canonry-contracts'
import { openReader, type ReaderFile } from '@canonry/canonry-db'
import { resolveProject } from './helpers.js'
import { readVisibilityReport } from './visibility-report.js'
import type { ReportRequest, ReportReply } from './visibility-report-queue.js'

const db = openReader(workerData as ReaderFile)
const read = db.$client.transaction(({ projectId, name, query }: ReportRequest) => {
  // A name can be reused between HTTP authorization and queue dispatch.
  // Pin the identity check and every page of evidence to one WAL snapshot.
  const project = resolveProject(db, name)
  if (project.id !== projectId) throw notFound('Project', name)
  return readVisibilityReport(db, project, query)
})

const port = parentPort!
port.on('message', (request: ReportRequest) => {
  let reply: ReportReply
  try {
    reply = { value: read(request) }
  } catch (error) {
    // Structured cloning an Error drops its application code and details.
    if (error instanceof AppError) {
      const { code, statusCode, message, details } = error
      reply = { error: { code, statusCode, message, details } }
    } else {
      const { code, statusCode, message, details } = internalError('Could not read the visibility report.')
      const cause = error instanceof Error
        ? { name: error.name, message: error.message, ...(error.stack ? { stack: error.stack } : {}) }
        : { name: 'Error', message: describeError(error) }
      reply = { error: { code, statusCode, message, details }, cause }
    }
  }
  port.postMessage(reply)
})
