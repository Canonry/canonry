import { readFileSync } from 'node:fs'

const failures = []
try {
  const [{ rules }, { countProblem, verify }] = await Promise.all([import('./proofs/rules.mjs'), import('./proofs/verify.mjs')])
  const { proofs } = JSON.parse(readFileSync(new URL('../test-setup/test-budget.json', import.meta.url), 'utf8'))
  const total = rules.reduce((sum, rule) => sum + rule.ensures.length, 0)
  console.log(`[prove] ${rules.length} production decisions, ${total} postconditions`)
  failures.push(countProblem(rules.length, proofs), ...await verify(rules))
} catch (error) {
  failures.push(error.message)
}
for (const failure of failures.filter(Boolean)) {
  console.error(`[prove] FAILED ${failure}`)
  process.exitCode = 1
}
