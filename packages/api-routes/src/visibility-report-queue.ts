import { AsyncLocalStorage } from 'node:async_hooks'
import type { ServerResponse } from 'node:http'
import { Worker } from 'node:worker_threads'
import { AppError, describeError, internalError, quotaExceeded, type ErrorCode, type VisibilityReportResponse } from '@canonry/canonry-contracts'
import type { ReaderFile } from '@canonry/canonry-db'

export interface ReportRequest {
  projectId: string
  name: string
  query: Record<string, unknown>
}

export interface ReportErrorCause {
  name: string
  message: string
  stack?: string
}

export type ReportReply =
  | { value: VisibilityReportResponse }
  | {
      error: { code: ErrorCode; statusCode: number; message: string; details?: Record<string, unknown> }
      cause?: ReportErrorCause
    }

export interface VisibilityReportQueueLogger {
  error(obj: Record<string, unknown>, msg: string): void
}

interface PendingRead {
  request: ReportRequest
  resolve: (value: VisibilityReportResponse | undefined) => void
  reject: (error: Error) => void
  detach: () => void
  runInScope: <T>(fn: () => T) => T
}

const MAX_WAITING = 16
const IDLE_MS = 60_000
const READ_TIMEOUT_MS = 120_000

// One reader per Fastify host. Only the current job crosses the message port.
// Queued requests retain neither a snapshot nor an open read transaction.
export class VisibilityReportQueue {
  private worker?: Worker
  private active?: PendingRead
  private readonly waiting: PendingRead[] = []
  private timer?: NodeJS.Timeout
  private closed = false
  // Capture the server registration scope so lazy worker creation never pins
  // the first caller's AsyncLocalStorage request context to later requests.
  private readonly workerScope = AsyncLocalStorage.snapshot()

  constructor(
    private readonly file: ReaderFile,
    private readonly log?: VisibilityReportQueueLogger,
  ) {}

  read(request: ReportRequest, response: ServerResponse): Promise<VisibilityReportResponse | undefined> {
    return new Promise((resolve, reject) => {
      if (this.closed) throw internalError('Visibility report reader closed.')
      if (response.destroyed || response.closed || response.writableEnded) return resolve(undefined)
      if (this.waiting.length >= MAX_WAITING) {
        throw quotaExceeded('visibility-report', { limit: MAX_WAITING }, 'The visibility report queue is full. Retry shortly.')
      }
      const runInScope = AsyncLocalStorage.snapshot()
      const cancel = () => {
        const index = this.waiting.indexOf(job)
        if (index >= 0) this.waiting.splice(index, 1)
        resolve(undefined)
      }
      const job: PendingRead = { request, resolve, reject, detach: () => response.off('close', cancel), runInScope }
      response.once('close', cancel)
      this.waiting.push(job)
      this.pump()
    })
  }

  async close() {
    this.closed = true
    clearTimeout(this.timer)
    const error = internalError('Visibility report reader closed.')
    for (const job of this.waiting.splice(0)) {
      job.detach()
      job.reject(error)
    }
    this.active?.reject(error)
    this.active = undefined
    const worker = this.worker
    this.worker = undefined
    await worker?.terminate()
  }

  private pump() {
    if (this.active || this.closed) return
    clearTimeout(this.timer)
    const job = this.waiting.shift()
    if (!job) {
      const idle = this.worker
      if (idle) {
        idle.unref()
        this.timer = setTimeout(() => {
          this.worker = undefined
          void idle.terminate()
        }, IDLE_MS).unref()
      }
      return
    }
    job.detach()
    this.active = job
    try {
      const worker = this.worker ??= this.start()
      worker.ref()
      this.timer = setTimeout(() => this.failed(worker, { reason: 'timeout', timeoutMs: READ_TIMEOUT_MS }), READ_TIMEOUT_MS)
      worker.postMessage(job.request)
    } catch (err) {
      this.failed(this.worker, {
        reason: 'dispatch-error',
        error: describeError(err),
        ...(err instanceof Error && err.stack ? { stack: err.stack } : {}),
      })
    }
  }

  private start() {
    const entry = import.meta.filename.endsWith('.ts') ? './visibility-report-worker.dev.mjs' : './visibility-report-worker.js'
    const worker = this.workerScope(() => new Worker(new URL(entry, import.meta.url), { workerData: this.file, execArgv: [] }))
    worker.on('message', (reply: ReportReply) => {
      if (this.worker !== worker || !this.active) return
      const job = this.active
      this.active = undefined
      if ('error' in reply) {
        if (reply.cause) {
          job.runInScope(() => this.log?.error({ projectId: job.request.projectId, cause: reply.cause }, 'Visibility report worker read failed'))
        }
        const { code, statusCode, message, details } = reply.error
        job.reject(new AppError(code, message, statusCode, details))
      } else job.resolve(reply.value)
      this.pump()
    })
    worker.once('error', (err) => this.failed(worker, {
      reason: 'worker-error',
      error: describeError(err),
      ...(err instanceof Error && err.stack ? { stack: err.stack } : {}),
    }))
    worker.once('exit', (exitCode) => this.failed(worker, { reason: 'worker-exit', exitCode }))
    return worker
  }

  private failed(worker: Worker | undefined, context: Record<string, unknown>) {
    // An error can be followed by exit after the next read has already started.
    if (this.worker !== worker) return
    const active = this.active
    const logFailure = () => this.log?.error({
      ...context,
      ...(active ? { projectId: active.request.projectId } : {}),
    }, 'Visibility report worker unavailable')
    if (active) active.runInScope(logFailure)
    else this.workerScope(logFailure)
    this.worker = undefined
    void worker?.terminate()
    active?.reject(internalError('Visibility report reader unavailable. Retry shortly.'))
    this.active = undefined
    this.pump()
  }
}
