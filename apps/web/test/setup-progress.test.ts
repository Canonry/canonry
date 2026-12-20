import { describe, expect, it } from 'vitest'

import { selectSetupProject } from '../src/pages/SetupPage.js'
import type { ProjectCommandCenterVm } from '../src/view-models.js'

describe('setup durable progress', () => {
  it('resumes the project handed off by Agent Readiness before another incomplete project', () => {
    const projects = [
      { project: { name: 'older-incomplete' }, queryCounts: { total: 0 } },
      { project: { name: 'mapped-project' }, queryCounts: { total: 0 } },
    ] as ProjectCommandCenterVm[]

    expect(selectSetupProject(projects, 'mapped-project')?.project.name).toBe('mapped-project')
    expect(selectSetupProject(projects, 'missing-project')).toBeNull()
  })
})
