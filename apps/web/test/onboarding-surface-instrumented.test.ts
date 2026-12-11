import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

// onboarding-launchpad-ui.test.tsx opens the real /setup route and verifies
// the first-run events received by the telemetry collector. Also cover the
// other surfaces that can take over during setup.
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../src')

function read(relativePath: string): string {
  return readFileSync(resolve(SRC, relativePath), 'utf8')
}

const TELEMETRY_MODULE = 'onboarding-telemetry'

describe('onboarding surfaces are instrumented', () => {
  it('instruments every onboarding surface the setup page can render', () => {
    // A surface that renders no telemetry is invisible in the funnel, and the
    // funnel then describes only the surfaces that do — which reads as data
    // rather than as a gap.
    for (const page of ['pages/OnboardingSetupPage.tsx', 'pages/ProjectSetupTracker.tsx', 'pages/SetupPage.tsx', 'components/setup/AiVisibilitySetupPanel.tsx']) {
      expect(read(page), `${page} should emit onboarding telemetry`).toContain(TELEMETRY_MODULE)
    }
  })

  it('tags each surface so two different funnels never pool into one number', () => {
    // The rescue wizard is its own funnel; the website form and the project's
    // tracker it opens are one first-run funnel.
    expect(read('pages/SetupPage.tsx')).toContain("surface: 'wizard'")
    expect(read('pages/OnboardingSetupPage.tsx')).toContain("useOnboardingTelemetry('platform')")
    expect(read('pages/ProjectSetupTracker.tsx')).toContain("useOnboardingTelemetry('platform')")
    // The tracker's AI Visibility panel reports where the check's outcome lands: the wizard funnel.
    expect(read('components/setup/AiVisibilitySetupPanel.tsx')).toContain("useOnboardingTelemetry('wizard')")
  })

  it('keeps the run step recordable after a reload, and scoped to one project', () => {
    // The success branch needs the component mounted when the run lands; the
    // failure branch does not. Persisting the launched run is what stops the
    // funnel from being able to record only failures. The marker is read BY
    // PROJECT so a run launched for one project is never reported against
    // another's onboarding, and marked handled so a remount cannot re-report it.
    const setup = read('pages/SetupPage.tsx')
    expect(setup).toContain("markOnboardingRunLaunched(createdProjectName, run.id, RunKinds['answer-visibility'])")
    expect(setup).toContain('readOnboardingLaunchedRun(resumeProjectName)')
    expect(setup).toContain('markOnboardingRunHandled')
  })
})
