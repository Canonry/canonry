// Prove that production functions keep their postconditions, and that the
// postconditions leave only one answer for every input. Without the second
// check a loose or empty contract would pass on broken code.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dafny } from './dafny.mjs'
import { DEADLINE_MINUTES, UNDECIDED, WORK_LIMIT } from './smt.mjs'
import { translate } from './translate.mjs'

const compiler = fileURLToPath(new URL('../../node_modules/lemmascript/tools/dist/lsc.js', import.meta.url))

const LIMITS = 'cannot be modelled. See the limits in docs/testing.md#formal-verification.'
const problems = {
  function: LIMITS,
  ensures: 'the code breaks this contract.',
  one_answer: 'the contract allows two different answers for the same input, so it could pass on broken code. Add postconditions until only one outcome fits.',
}

// Reads a proof text like Dafny's scanner: a comment, string or character, or else a name, which can hold a `'`.
const PROSE = /(\/\/[^\r\n]*|\/\*(?:(?!\/\*)[\s\S])*?\*\/|@"(?:[^"]|"")*"|"(?:[^"\\\n]|\\.)*"|'(?:[^\w'?\\\n]|\\'|\\[^'\n]+)')|[\w'?]+/gu
// Dafny takes each of these for granted and ends with exit 0. It refuses others itself, such as a lemma without
// a body. A type with `witness *` can be empty, and then every lemma about it holds.
const ASSUMPTION = /\b(?:abstract|assume|[Aa]xiom|expect|include|requires|selective_checking|trait)\b|\b(?:decreases|witness)\s*\*|:verify\s+false|\/\*/

/** The first words with which a proof text takes something for granted, if any. */
export function assumption(text) {
  return ASSUMPTION.exec(text.replace(PROSE, (token, prose) => prose ? ' ' : token))?.[0]
}

// A line of the proof text that declares something: what stands before the keyword, and the name. Attributes such as `{:axiom}` can come first.
const KIND = '(?:datatype|function|lemma|method|predicate|type)(?: \\{:[^}]*\\})*'
const DECLARATION = new RegExp(`^((?:(?:ghost|opaque) )*)${KIND} (\\w+)`)

// Dafny ends each part of a proof at DEADLINE_MINUTES and then prints a line. If its solver
// has died, for example without memory, it can stay silent for ever.
const SILENCE_MINUTES = DEADLINE_MINUTES + 1

function run(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, LSC_RUN_LOG: 'false' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let silent = 0
    // Counts minutes. One long timer would also end the run after the computer was asleep.
    const clock = setInterval(() => {
      // The first count can come right after a line, so one more makes them full minutes.
      if (++silent <= SILENCE_MINUTES) return
      child.kill('SIGKILL')
      // Behind a wrapper script, Dafny itself still holds the output open.
      child.stdout.destroy()
      child.stderr.destroy()
    }, 60_000).unref()
    child.stdout.on('data', chunk => { stdout += chunk; silent = 0 })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.once('error', reject)
    child.once('close', (status, signal) => {
      clearInterval(clock)
      resolve({ status: silent <= SILENCE_MINUTES ? status ?? signal : 'silent', stdout, stderr })
    })
  })
}

// Restate the contract for two free answers. Both fit only if they are the same.
// A sort comparator may return any number with the right sign. A switch compiles
// to a method whose contract names its result `res`.
function oneAnswer(proof, { file, name, id = name, ensures, unique }) {
  assert.ok(unique === undefined || unique === 'sign', `${id}: unknown unique option`)
  const same = unique === 'sign'
    ? '(answer_a < 0) == (answer_b < 0) && (answer_a > 0) == (answer_b > 0)'
    : 'answer_a == answer_b'
  const method = proof.match(new RegExp(`^method ${id}\\((.*)\\) returns \\(res: (.+)\\)\\n((?:  ensures .+\\n)+)\\{$`, 'm'))
  let parameters, output, fits, contract
  if (method) {
    [, parameters, output, contract] = method
    fits = answer => contract.replace(/\bres\b/g, answer).replace(/^ {2}ensures /gm, '  requires ')
  } else {
    [, output] = proof.match(new RegExp(`^function ${id}\\(.*\\): (.+)$`, 'm')) ?? []
    ;[, parameters, contract] = proof.match(new RegExp(`^lemma ${id}_ensures\\((.*)\\)\\n((?:  ensures .+\\n)+)\\{\\n\\}$`, 'm')) ?? []
    const call = `${id}(${[...(parameters ?? '').matchAll(/(\w+): /g)].map(([, parameter]) => parameter).join(', ')})`
    fits = answer => contract.replaceAll(call, answer).replace(/^ {2}ensures /gm, '  requires ')
  }
  assert.ok(output && contract, `${file}#${name}: ${LIMITS}`)
  assert.equal(contract.match(/^ {2}ensures /gm).length, ensures.length, `${file}#${name}: expected ${ensures.length} postconditions in the generated proof`)
  return `lemma ${id}_one_answer(${[parameters, `answer_a: ${output}`, `answer_b: ${output}`].filter(Boolean).join(', ')})
${fits('answer_a')}${fits('answer_b')}  ensures ${same}
{
}
`
}

/**
 * Returns one message per failed check, or an empty list.
 * `models` returns further Dafny (histories and other lemmas), which may use the rules.
 * `alongside` runs while Dafny verifies, on hosts with the cores for it.
 * @param {object[]} rules
 * @param {{ program?: string, models?: () => Promise<string>, alongside?: () => Promise<string[]> }} [options]
 * @returns {Promise<string[]>}
 */
export async function verify(rules, { program, models, alongside } = {}) {
  const byId = new Map(rules.map(rule => [rule.id ?? rule.name, rule]))
  assert.ok(byId.size, 'Empty proof registry')
  assert.equal(byId.size, rules.length, 'Duplicate proof names')
  const verifier = dafny()
  const cwd = mkdtempSync(join(tmpdir(), 'canonry-proof-'))
  try {
    writeFileSync(join(cwd, 'rules.ts'), program ?? await translate(rules))
    const [generator, extra = ''] = await Promise.all([
      run(process.execPath, [compiler, 'gen', '--backend=dafny', 'rules.ts'], cwd),
      models?.(),
    ])
    assert.equal(generator.status, 0, `A function ${LIMITS} ${generator.stderr.trim().split('\n').at(-1)}`)
    const generated = readFileSync(join(cwd, 'rules.dfy'), 'utf8')
    const assumed = assumption(`${generated}\n${extra}`)
    assert.ok(!assumed, `The new proof would rest on an assumption, \`${assumed}\`. \`%\` is not supported.`)
    // Dafny needs longer for each proof when it has more text loaded, so two runs take half the time of one.
    // The run for the models reads the rules, and leaves proving them to the other run.
    const texts = { rules: [generated, ...rules.map(rule => oneAnswer(generated, rule))].join('\n') }
    if (extra) texts.models = `include "rules.dfy"\n${extra}`
    for (const name in texts) writeFileSync(join(cwd, `${name}.dfy`), texts[name])
    const workers = availableParallelism() < 8 ? '1' : '2'
    async function prove(name) {
      const result = await run(verifier, ['verify', '--cores', workers, '--resource-limit', String(WORK_LIMIT), '--verification-time-limit', String(DEADLINE_MINUTES * 60), '--progress', 'Batch', `${name}.dfy`], cwd)
      // The progress lines only show that Dafny is alive.
      const report = result.stdout.replace(/^Verified \d+\/\d+ [^\n]*\n/gm, '').trim()
      console.log(report)
      // A warning, for example about a lemma without a body, fails the run too.
      return { ...result, errors: [...report.matchAll(/^(rules|models)\.dfy\((\d+),(\d+)\): (Error|Warning):? ?(.*)$/gm)] }
    }
    const [runs, sideFailures = []] = await Promise.all([Promise.all(Object.keys(texts).map(prove)), alongside?.()])

    // Point at the production function or the model lemma. The generated file is already gone when an agent reads this.
    const failures = new Map()
    for (const [, name, line, column, severity, error] of runs.flatMap(({ errors }) => errors)) {
      const lines = texts[name].split('\n')
      // When a declaration misses a brace, Dafny finds the mistake at or before the keyword of the next one.
      const [, modifiers = ''] = DECLARATION.exec(lines[line - 1]) ?? []
      const above = /^(?:\S+ expected|invalid \w+)$/.test(error) && Number(column) <= modifiers.length
      const owner = lines.slice(0, above ? line - 1 : Number(line)).findLast(text => DECLARATION.test(text)) ?? ''
      const [, , declared] = DECLARATION.exec(owner) ?? []
      const [, id, kind = 'function'] = /^(\w+?)(?:_(ensures|one_answer))?$/.exec(declared ?? '') ?? []
      const rule = byId.get(id) ?? byId.get(declared)
      const found = rule && byId.get(id) === rule ? kind : 'function'
      const subject = rule
        ? `${rule.file}#${rule.name}${rule.id ? ` (${rule.id})` : ''}`
        : `the proof model ${declared ? `${declared} in ${modelFile(declared) ?? 'scripts/proofs/'}` : `on generated line ${line}`}`
      const refuted = rule
        ? `${subject}: ${owner.startsWith('method ') && found === 'function' ? problems.ensures : problems[found]}`
        : `${subject} does not verify. Read it and the production code it is bound to.`
      const [part, message] = severity === 'Warning'
        ? ['warning', `Dafny warns about ${subject}: ${error.trim()}`]
        // A limit, a solver exception or "inconclusive". A solver that died can be an internal error.
        : [found, /^(?:Verification|Internal error) /.test(error) ? `Dafny could not decide ${subject} (${error.trim()}). ${UNDECIDED}` : refuted]
      const key = rule ? (rule.id ?? rule.name) : declared ?? line
      failures.set(key, { ...failures.get(key), [part]: message })
    }
    // A body that cannot be modelled makes every later message about it noise.
    const messages = [...failures.values()].flatMap(entry => entry.function ?? Object.values(entry))
    for (const { status, stdout, stderr, errors } of runs) {
      // In a run that did not finish, the last line names the proof that Dafny was at.
      const [, proof] = stdout.includes(' finished with ') ? [] : /.*Waiting for (.+) to verify/s.exec(stdout) ?? []
      if (status === 'silent') {
        messages.push(`Dafny stopped at ${proof ?? 'the first proof'}: no output for ${SILENCE_MINUTES} minutes. Its solver has probably died, for example because memory ran out. The proofs from there on have no result. Run it again.`)
      } else if (status !== 0 && (status !== 4 || !errors.length)) {
        // Exit 4 is a finished run with failed proofs. Any other one can hide proofs without a result.
        messages.push([`Dafny failed with exit ${status}${proof ? ` at ${proof}` : ''}`, stderr.trim().split('\n')[0]].filter(Boolean).join(': '))
      }
    }
    // Both runs read the rules, so a mistake in their text fails both.
    return [...sideFailures, ...new Set(messages)]
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

// The file that declares a part of a model, so a failure names where to start reading.
function modelFile(declared) {
  const folder = new URL('.', import.meta.url)
  const declaration = new RegExp(`\\b${KIND} ${declared}\\b`)
  const file = readdirSync(folder).sort().find(name => /\.(?:dfy|mjs)$/.test(name) && declaration.test(readFileSync(new URL(name, folder), 'utf8')))
  return file && `scripts/proofs/${file}`
}

/** The proof counts are explicit, so a proof cannot disappear unnoticed. */
export function countProblem(kind, actual, expected) {
  if (actual === expected) return undefined
  const count = `PROOF_COUNT_CHANGED: test-setup/test-budget.json lists ${expected} ${kind}, the proofs have ${actual}.`
  return actual < expected
    ? `${count} Restore the missing proof, or lower "${kind}" and say in the PR what covers that rule now.`
    : `${count} Raise "${kind}" to ${actual}.`
}
