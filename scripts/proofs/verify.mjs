// Prove that production functions keep their postconditions, and that the
// postconditions leave only one answer for every input. Without the second
// check a loose or empty contract would pass on broken code.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dafny } from './dafny.mjs'
import { translate } from './translate.mjs'

const compiler = fileURLToPath(new URL('../../node_modules/lemmascript/tools/dist/lsc.js', import.meta.url))

const LIMITS = 'cannot be modelled. See the limits in docs/testing.md#formal-verification.'
const problems = {
  function: LIMITS,
  ensures: 'the code breaks this contract.',
  one_answer: 'the contract allows two different answers for the same input, so it could pass on broken code. Add postconditions until only one outcome fits.',
}

// Restate the contract for two free answers. Both fit only if they are the same.
// A sort comparator may return any number with the right sign.
function oneAnswer(proof, { file, name, id = name, ensures, unique }) {
  assert.ok(unique === undefined || unique === 'sign', `${id}: unknown unique option`)
  const [, output] = proof.match(new RegExp(`^function ${id}\\(.*\\): (.+)$`, 'm')) ?? []
  const [, parameters, contract] = proof.match(new RegExp(`^lemma ${id}_ensures\\((.*)\\)\\n((?:  ensures .+\\n)+)\\{\\n\\}$`, 'm')) ?? []
  assert.ok(output && contract, `${file}#${name}: ${LIMITS}`)
  assert.equal(contract.match(/^ {2}ensures /gm).length, ensures.length, id)
  const call = `${id}(${[...parameters.matchAll(/(\w+): /g)].map(([, parameter]) => parameter).join(', ')})`
  const fits = answer => contract.replaceAll(call, answer).replace(/^ {2}ensures /gm, '  requires ')
  const same = unique === 'sign'
    ? '(answer_a < 0) == (answer_b < 0) && (answer_a > 0) == (answer_b > 0)'
    : 'answer_a == answer_b'
  return `lemma ${id}_one_answer(${[parameters, `answer_a: ${output}`, `answer_b: ${output}`].filter(Boolean).join(', ')})
${fits('answer_a')}${fits('answer_b')}  ensures ${same}
{
}
`
}

/** Returns one message per failed check, or an empty list. */
export async function verify(rules) {
  const byId = new Map(rules.map(rule => [rule.id ?? rule.name, rule]))
  assert.ok(byId.size, 'Empty proof registry')
  assert.equal(byId.size, rules.length, 'Duplicate proof names')
  const verifier = dafny()
  const cwd = mkdtempSync(join(tmpdir(), 'canonry-proof-'))
  try {
    writeFileSync(join(cwd, 'rules.ts'), await translate(rules))
    const { status: generatorStatus, stderr } = spawnSync(process.execPath, [compiler, 'gen', '--backend=dafny', 'rules.ts'], {
      cwd, encoding: 'utf8', env: { ...process.env, LSC_RUN_LOG: 'false' },
    })
    assert.equal(generatorStatus, 0, `A function ${LIMITS} ${stderr.trim().split('\n').at(-1)}`)
    const generated = readFileSync(join(cwd, 'rules.dfy'), 'utf8')
    const code = generated.replace(/"(?:[^"\\]|\\.)*"/g, '""')
    assert.ok(!/\b(?:assume|axiom|requires)\b|:verify\s+false/.test(code), 'The new proof would rest on an assumption. `%` is not supported.')
    const proof = [generated, ...rules.map(rule => oneAnswer(generated, rule))].join('\n')
    writeFileSync(join(cwd, 'rules.dfy'), proof)
    const { status, stdout, error } = spawnSync(verifier, ['verify', '--cores', '2', '--verification-time-limit', '30', 'rules.dfy'], {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
    })
    if (error) throw error
    console.log(stdout.trim())
    if (status === 0) return []

    // Point at the production function. The generated file is already gone when an agent reads this.
    const lines = proof.split('\n')
    const failures = new Map()
    for (const [, line] of stdout.matchAll(/^rules\.dfy\((\d+),\d+\): Error/gm)) {
      const owner = lines.slice(0, Number(line)).findLast(text => /^(?:function|lemma) /.test(text)) ?? ''
      const [, id, kind = 'function'] = /^(?:function|lemma) (\w+?)(?:_(ensures|one_answer))?\(/.exec(owner) ?? []
      const rule = byId.get(id)
      const message = rule ? `${rule.file}#${rule.name}${rule.id ? ` (${rule.id})` : ''}: ${problems[kind]}` : `Dafny error on generated line ${line}`
      failures.set(id, { ...failures.get(id), [kind]: message })
    }
    // A body that cannot be modelled makes every later message about it noise.
    const messages = [...failures.values()].flatMap(found => found.function ?? Object.values(found))
    return messages.length ? messages : [`Dafny failed with exit ${status}`]
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

/** The registry size is explicit, so a proof cannot disappear unnoticed. */
export function countProblem(actual, expected) {
  if (actual === expected) return undefined
  const count = `PROOF_COUNT_CHANGED: test-setup/test-budget.json lists ${expected} proofs, the registry has ${actual}.`
  return actual < expected
    ? `${count} Restore the missing proof, or lower "proofs" and say in the PR what covers that rule now.`
    : `${count} Raise "proofs" to ${actual}.`
}
