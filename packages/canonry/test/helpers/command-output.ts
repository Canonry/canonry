import { vi } from 'vitest'

type Run = () => void | Promise<void>

/** Capture both output paths so a stray human line also fails a machine-format assertion. */
export async function captureLog(run: Run): Promise<string> {
  let output = ''
  const log = vi.spyOn(console, 'log').mockImplementation((...args) => { output += `${args.join(' ')}\n` })
  const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    output += String(chunk)
    return true
  })
  try {
    await run()
    return output.replace(/\n$/, '')
  } finally {
    write.mockRestore()
    log.mockRestore()
  }
}

export async function captureJsonl(run: Run): Promise<string[]> {
  const output = await captureLog(run)
  return output === '' ? [] : output.split('\n')
}
