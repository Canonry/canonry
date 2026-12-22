// pnpm prove: every failure is one line an agent can act on, never a stack trace.
const failures = []
try {
  const { prove } = await import('./proofs/run.mjs')
  failures.push(...await prove())
} catch (error) {
  failures.push(...(error.failures ?? [error.message]))
}
for (const failure of failures) {
  console.error(`[prove] FAILED ${failure}`)
  process.exitCode = 1
}
