import { useEffect, useState } from 'react'
import type { MeasurementDraftResponse } from '@canonry/canonry-contracts'

import type { AdvancedMeasurementService } from './service.js'
import { countedChanges, eachRun, setupIssues, sharedPropertyNames, type SetupIssue, type SharedPropertyName } from './setup-checks.js'

type Draft = NonNullable<MeasurementDraftResponse['draft']>

/** A setup the server found ready, and exactly the version of it. Publishing is only ever this. */
export interface ReviewedSetup {
  etag: string
  baseActiveRevision: number | null
  compiledChecksum: string
  eachRun: string
  changes: string | null
}

interface CheckResult {
  /** The version of the setup, its queries and its engines this is about. */
  key: string
  failed: boolean
  issues: readonly SetupIssue[]
  sharedNames: readonly SharedPropertyName[]
  reviewed: ReviewedSetup | null
}

export interface SetupCheck {
  state: 'checking' | 'checked' | 'failed'
  /** The latest known problems. While a change is being checked they are the ones from before it. */
  issues: readonly SetupIssue[]
  sharedNames: readonly SharedPropertyName[]
  reviewed: ReviewedSetup | null
  checkAgain: () => void
}

// One value each, so nothing that depends on them runs again while no check has answered.
const NO_ISSUES: readonly SetupIssue[] = []
const NO_SHARED_NAMES: readonly SharedPropertyName[] = []

/**
 * Asks the server to check the saved draft after every change, so problems show while they are being made
 * and Review has nothing to start. It waits while another change is being saved.
 */
export function useSetupCheck({ service, projectName, draft, etag, queries, engineReady, ready, isSaving, onPublishedElsewhere }: {
  service: AdvancedMeasurementService
  projectName: string
  draft: Draft | null
  etag: string | null
  queries: readonly { id: string; query: string }[]
  engineReady: boolean | undefined
  /** False while something the check describes is still loading. */
  ready: boolean
  isSaving: boolean
  onPublishedElsewhere: () => void
}): SetupCheck {
  const [result, setResult] = useState<CheckResult | null>(null)
  const [attempt, setAttempt] = useState(0)
  const key = ready && draft && etag && draft.authoring.targets.length > 0
    ? JSON.stringify([attempt, draft.id, etag, engineReady, queries.map(({ id, query }) => [id, query])])
    : null
  const isDue = key !== null && !isSaving && result?.key !== key

  useEffect(() => {
    if (!isDue || !draft || !etag) return
    let cancelled = false
    const { authoring, baseActiveRevision } = draft
    const failed: CheckResult = { key, failed: true, issues: NO_ISSUES, sharedNames: NO_SHARED_NAMES, reviewed: null }
    void service.diffPreview(projectName).then(preview => {
      if (cancelled) return
      if (preview.ok && preview.diff.activeRevision !== baseActiveRevision) {
        setResult(failed)
        onPublishedElsewhere()
        return
      }
      setResult({
        key,
        failed: false,
        issues: setupIssues(preview.checks, { authoring, queries }),
        sharedNames: sharedPropertyNames(preview.checks, authoring),
        reviewed: preview.ok && authoring.assignments.length > 0 ? {
          etag,
          baseActiveRevision,
          compiledChecksum: preview.compiledChecksum,
          eachRun: eachRun(preview.plan),
          changes: countedChanges(preview.checks, preview.diff),
        } : null,
      })
    }, () => {
      if (!cancelled) setResult(failed)
    })
    return () => { cancelled = true }
  }, [isDue, key])

  const current = result?.key === key ? result : null
  return {
    state: !current ? 'checking' : current.failed ? 'failed' : 'checked',
    issues: result?.issues ?? NO_ISSUES,
    sharedNames: result?.sharedNames ?? NO_SHARED_NAMES,
    reviewed: current?.reviewed ?? null,
    checkAgain: () => setAttempt(count => count + 1),
  }
}
