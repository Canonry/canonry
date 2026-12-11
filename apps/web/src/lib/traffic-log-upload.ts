import { AccessLogChunker, readAccessLogLines, TrafficLogFormats, type TrafficLogImportResponse } from '@canonry/canonry-contracts'
import { importServerTrafficLog } from '../api.js'

interface TrafficLogUploadOptions {
  projectName: string
  signal: AbortSignal
  onBytesRead(bytes: number): void
  onStatus(status: 'reading' | 'importing'): void
  onResponse(response: TrafficLogImportResponse): void
}

/** Bounded streaming I/O; the CLI and browser share line and request boundaries. */
export async function uploadTrafficLogFile(file: File, options: TrafficLogUploadOptions): Promise<void> {
  const { signal } = options
  signal.throwIfAborted()
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer())
  signal.throwIfAborted()
  const gzip = head[0] === 0x1f && head[1] === 0x8b
  if (gzip && typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot read gzip files. Unzip the file first, or use a browser that supports gzip decompression.')
  }
  let bytesRead = 0
  const measured = file.stream().pipeThrough(new TransformStream({
    transform(chunk: Uint8Array<ArrayBuffer>, controller) {
      signal.throwIfAborted()
      bytesRead += chunk.byteLength
      options.onBytesRead(bytesRead)
      controller.enqueue(chunk)
    },
  }), { signal })
  const decoded = (gzip ? measured.pipeThrough(new DecompressionStream('gzip'), { signal }) : measured)
    .pipeThrough(new TextDecoderStream(), { signal })
  const reader = decoded.getReader()
  const cancel = () => { void reader.cancel(signal.reason).catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  async function* text(): AsyncGenerator<string> {
    while (true) {
      signal.throwIfAborted()
      const next = await reader.read()
      signal.throwIfAborted()
      if (next.done) return
      yield next.value
    }
  }
  const chunker = new AccessLogChunker()
  const send = async (chunk: { text: string; firstLineNumber: number }) => {
    signal.throwIfAborted()
    options.onStatus('importing')
    const response = await importServerTrafficLog(options.projectName, { ...chunk, format: TrafficLogFormats.combined }, signal)
    signal.throwIfAborted()
    options.onResponse(response)
    options.onStatus('reading')
  }
  try {
    for await (const line of readAccessLogLines(text())) {
      signal.throwIfAborted()
      for (const chunk of chunker.push(line)) await send(chunk)
    }
    for (const chunk of chunker.finish()) await send(chunk)
    signal.throwIfAborted()
  } finally {
    signal.removeEventListener('abort', cancel)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
