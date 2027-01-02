import fs from 'node:fs'
import { Script } from 'node:vm'
import { expect, test, vi } from 'vitest'
import { parse } from 'yaml'

const workflow = parse(fs.readFileSync(new URL('../.github/workflows/publish.yml', import.meta.url), 'utf8')) as {
  jobs: Record<string, {
    needs?: string[]
    if?: string
    outputs?: Record<string, string>
    permissions?: Record<string, string>
    steps?: { id?: string; name?: string; uses?: string; if?: string; 'continue-on-error'?: boolean; with?: Record<string, string> }[]
  }>
}
const ciWorkflow = parse(fs.readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')) as {
  jobs: Record<string, { name?: string; needs?: string[] }>
}
const source = workflow.jobs.ci?.steps?.find(step => step.name === 'Require successful CI for the release commit')?.with?.script
if (!source) throw new Error('Missing publish CI gate')
const script = new Script(`(async () => { ${source} })()`)

interface WorkflowRun {
  id: number
  head_sha: string
  head_branch: string
  event: string
  status: string
  conclusion: string | null
  html_url: string
}

interface WorkflowJob {
  name: string
  status: string
  conclusion: string | null
}

const sha = 'a'.repeat(40)
const run = (overrides: Partial<WorkflowRun> = {}): WorkflowRun => ({
  id: 10, head_sha: sha, head_branch: 'main', event: 'push',
  status: 'completed', conclusion: 'success', html_url: 'https://github.com/Canonry/canonry/actions/runs/10',
  ...overrides,
})
const job = (overrides: Partial<WorkflowJob> = {}): WorkflowJob => ({
  name: 'validate', status: 'completed', conclusion: 'success', ...overrides,
})

function execute(responses: (WorkflowRun[] | Error)[], jobResponses: (WorkflowJob[] | Error)[] = [[job()]]) {
  let now = 0
  let calls = 0
  let jobCalls = 0
  const listWorkflowRuns = vi.fn(async () => {
    const response = responses[Math.min(calls++, responses.length - 1)]
    if (response instanceof Error) throw response
    return { data: { workflow_runs: response } }
  })
  const listJobsForWorkflowRun = vi.fn(async (_params: { run_id: number }) => {
    const response = jobResponses[Math.min(jobCalls++, jobResponses.length - 1)]
    if (response instanceof Error) throw response
    return { data: { jobs: response } }
  })
  const info = vi.fn()
  const setOutput = vi.fn()
  const result = script.runInNewContext({
    github: { rest: { actions: { listWorkflowRuns, listJobsForWorkflowRun } } },
    context: { repo: { owner: 'Canonry', repo: 'canonry' }, sha, ref: 'refs/heads/main' },
    core: { info, setOutput },
    Date: { now: () => now },
    setTimeout: (resolve: () => void, delay: number) => { now += delay; resolve() },
  }) as Promise<void>
  return { result, listWorkflowRuns, listJobsForWorkflowRun, info, setOutput }
}

test('npm publication requires the CI gate, which queries the exact push commit and workflow', async () => {
  expect(workflow.jobs['publish-npm']?.needs).toContain('ci')
  const gate = execute([[run()]])
  await expect(gate.result).resolves.toBeUndefined()
  expect(gate.listWorkflowRuns).toHaveBeenCalledExactlyOnceWith({
    owner: 'Canonry', repo: 'canonry', workflow_id: 'ci.yml', head_sha: sha,
    branch: 'main', event: 'push', per_page: 100,
  })
  expect(gate.listJobsForWorkflowRun).toHaveBeenCalledExactlyOnceWith({
    owner: 'Canonry', repo: 'canonry', run_id: 10, filter: 'latest', per_page: 100,
  })
  expect(gate.info).toHaveBeenCalledWith(expect.stringContaining(`CI validate passed for ${sha}`))
  expect(gate.setOutput).toHaveBeenCalledExactlyOnceWith('run_id', '10')
})

test('the gate job in ci.yml covers the release checks and the artifact that npm publishes', () => {
  const validate = ciWorkflow.jobs.validate
  expect(validate).toBeDefined()
  // Actions reports a job without `name:` under its key, which the gate matches.
  expect(validate?.name).toBeUndefined()
  expect(validate?.needs).toEqual(expect.arrayContaining(['typecheck', 'test', 'lint', 'build', 'publish-smoke-test']))
  expect(validate?.needs).not.toContain('docker-build')
})

test('publication downloads the smoke-tested artifact from the authorized CI run', () => {
  const ci = workflow.jobs.ci!
  const gate = ci.steps!.find(step => step.name === 'Require successful CI for the release commit')!
  expect(gate.id).toBeTruthy()
  expect(ci.outputs?.run_id).toBe(`\${{ steps.${gate.id}.outputs.run_id }}`)
  const publish = workflow.jobs['publish-npm']!
  const download = publish.steps!.find(step => step.uses?.startsWith('actions/download-artifact@') && step.with?.['run-id'])!
  expect(publish.permissions?.actions).toBe('read')
  expect(download.with?.['run-id']).toBe('${{ needs.ci.outputs.run_id }}')
  expect(download.with?.['github-token']).toBe('${{ github.token }}')
  expect(download.with?.name).toBe('canonry-package')
})

test('only a successful owner package check authorizes its artifact for npm', () => {
  const owner = workflow.jobs['owner-package']!
  const publish = workflow.jobs['publish-npm']!
  expect(publish.needs).toContain('owner-package')
  expect(owner.permissions).toEqual({ contents: 'read' })
  const smoke = owner.steps!.find(step => step.uses === './.github/actions/smoke-package')!
  const upload = owner.steps!.find(step => step.uses?.startsWith('actions/upload-artifact@'))!
  expect(smoke.if).toBeUndefined()
  expect(smoke['continue-on-error']).toBeUndefined()
  expect(owner.steps!.indexOf(upload)).toBeLessThan(owner.steps!.indexOf(smoke))
  const downloads = publish.steps!.filter(step => step.uses?.startsWith('actions/download-artifact@'))
  // These conditions use only comparisons, boolean operators and cancelled().
  const allowed = (condition: string, ownerOnly: boolean, result: string) => new Script(condition).runInNewContext({
    cancelled: () => false,
    github: { ref_name: 'main', event_name: 'push', event: { repository: { default_branch: 'main' } } },
    needs: {
      policy: { result: 'success', outputs: { owner_only: String(ownerOnly) } },
      version: { result: 'success', outputs: { version_changed: 'true' } },
      'owner-package': { result },
      'plugin-drift': { result: ownerOnly ? 'skipped' : 'success' },
      ci: { result: ownerOnly ? 'skipped' : 'success', outputs: { run_id: ownerOnly ? '' : '10' } },
    },
  }) as boolean
  for (const result of ['success', 'failure', 'cancelled', 'skipped']) {
    expect(allowed(publish.if!, true, result)).toBe(result === 'success')
  }
  expect(allowed(publish.if!, false, 'skipped')).toBe(true)
  for (const ownerOnly of [true, false]) {
    expect(allowed(owner.if!, ownerOnly, 'skipped')).toBe(ownerOnly)
    const selected = downloads.filter(step => allowed(step.if!, ownerOnly, 'success'))
    expect(selected).toHaveLength(1)
    expect(selected[0]!.with?.name).toBe(upload.with?.name)
    expect(Boolean(selected[0]!.with?.['run-id'])).toBe(!ownerOnly)
  }
})

test('a pushed Docker image waits for the same checks as npm', () => {
  const docker = workflow.jobs['publish-docker']!
  expect(docker.needs).toEqual(expect.arrayContaining(['ci', 'owner-package']))
  const allowed = (condition: string, options: { ownerOnly: boolean; event?: string; result?: string; drift?: string; version?: boolean; image?: boolean }) =>
    new Script(condition.replace(/^\$\{\{|\}\}$/g, '')).runInNewContext({
      cancelled: () => false,
      github: { ref_name: 'main', event_name: options.event ?? 'push', event: { repository: { default_branch: 'main' } } },
      needs: {
        policy: { result: 'success', outputs: { owner_only: String(options.ownerOnly) } },
        version: { result: 'success', outputs: { version_changed: String(options.version ?? false), docker_changed: String(options.image ?? true) } },
        'plugin-drift': { result: options.ownerOnly ? 'skipped' : options.drift ?? 'success' },
        ci: { result: options.ownerOnly ? 'skipped' : options.result ?? 'success' },
        'owner-package': { result: options.ownerOnly ? options.result ?? 'success' : 'skipped' },
      },
    }) as boolean
  for (const ownerOnly of [true, false]) {
    for (const result of ['success', 'failure', 'cancelled', 'skipped']) {
      expect(allowed(docker.if!, { ownerOnly, result })).toBe(result === 'success')
    }
    expect(allowed(docker.if!, { ownerOnly, image: false })).toBe(false)
    // The check runs whenever the image would, also without a new version.
    const check = workflow.jobs[ownerOnly ? 'owner-package' : 'ci']!.if!
    for (const [version, image] of [[true, false], [false, true], [false, false]] as const) {
      expect(allowed(check, { ownerOnly, version, image })).toBe(version || image)
    }
  }
  expect(allowed(docker.if!, { ownerOnly: false, drift: 'failure' })).toBe(false)
  expect(allowed(docker.if!, { ownerOnly: false, event: 'workflow_dispatch', result: 'skipped' })).toBe(true)
})

test('the gate waits for CI to appear and validate to complete', async () => {
  const inProgress = run({ status: 'in_progress', conclusion: null })
  const gate = execute([[], [inProgress], [inProgress]], [[], [job({ status: 'in_progress', conclusion: null })], [job()]])
  await expect(gate.result).resolves.toBeUndefined()
  expect(gate.listWorkflowRuns).toHaveBeenCalledTimes(4)
  expect(gate.setOutput).toHaveBeenCalledExactlyOnceWith('run_id', '10')
})

test('a failed Docker image build does not block npm when validate passed', async () => {
  const gate = execute([[run({ conclusion: 'failure' })]], [[job({ name: 'docker-build', conclusion: 'failure' }), job()]])
  await expect(gate.result).resolves.toBeUndefined()
  expect(gate.setOutput).toHaveBeenCalledExactlyOnceWith('run_id', '10')
})

test('the gate does not wait for jobs outside validate', async () => {
  const gate = execute(
    [[run({ status: 'in_progress', conclusion: null })]],
    [[job({ name: 'docker-build', status: 'in_progress', conclusion: null }), job()]],
  )
  await expect(gate.result).resolves.toBeUndefined()
  expect(gate.listWorkflowRuns).toHaveBeenCalledOnce()
})

test.each(['failure', 'cancelled', 'timed_out', 'skipped', 'neutral', 'action_required', null])(
  'validate with conclusion %s cannot authorize publication', async (conclusion) => {
    const gate = execute([[run()]], [[job({ conclusion })]])
    await expect(gate.result).rejects.toThrow(`validate ended with ${conclusion}`)
    expect(gate.setOutput).not.toHaveBeenCalled()
  },
)

test('a completed CI run without a validate result fails without waiting', async () => {
  const gate = execute([[run({ conclusion: 'cancelled' })]], [[job({ name: 'typecheck', conclusion: 'cancelled' })]])
  await expect(gate.result).rejects.toThrow('CI 10 ended with cancelled and no completed validate job')
  expect(gate.listWorkflowRuns).toHaveBeenCalledOnce()
  expect(gate.setOutput).not.toHaveBeenCalled()
})

test.each([
  { head_sha: 'b'.repeat(40) },
  { head_branch: 'feature' },
  { event: 'pull_request' },
])('success for unrelated CI is refused: %j', async (overrides) => {
  const gate = execute([[run(overrides)]])
  await expect(gate.result).rejects.toThrow('Timed out')
  expect(gate.listJobsForWorkflowRun).not.toHaveBeenCalled()
})

test('an older success cannot override a newer failed CI run', async () => {
  const gate = execute([[run(), run({ id: 11, conclusion: 'failure' })]], [[job({ conclusion: 'failure' })]])
  await expect(gate.result).rejects.toThrow('CI 11 validate ended with failure')
  expect(gate.listJobsForWorkflowRun).toHaveBeenCalledWith(expect.objectContaining({ run_id: 11 }))
})

test('missing CI times out and API errors fail publication', async () => {
  const missing = execute([[]])
  await expect(missing.result).rejects.toThrow('Timed out')
  expect(missing.listWorkflowRuns).toHaveBeenCalledTimes(100)
  await expect(execute([new Error('GitHub API unavailable')]).result).rejects.toThrow('GitHub API unavailable')
  await expect(execute([[run()]], [new Error('GitHub API unavailable')]).result).rejects.toThrow('GitHub API unavailable')
})
