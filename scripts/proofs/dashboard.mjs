import { SetupTrackStates } from '../../packages/contracts/src/project-setup.ts'
import { CitationStates, MentionStates, MentionTransitions, VisibilityStates } from '../../packages/contracts/src/run.ts'

function rule(file, name, ensures, options = {}) {
  return { file: 'apps/web/src/' + file, name, ensures, ...options }
}

const setup = 'pages/ProjectSetupTracker.tsx'
const project = 'pages/ProjectPage.tsx'
const research = 'components/project/ResearchQueriesSection.tsx'
const portfolio = 'components/project/advanced-measurement/model.ts'
const review = 'components/project/advanced-measurement/SetupQueriesGroupsReview.tsx'
const scan = 'components/project/SiteHealthSection.tsx'
const evidence = 'components/project/EvidenceTable.tsx'
const integrity = 'components/project/ConversionIntegritySection.tsx'
const setupState = { strings: ['SetupTrackState'], bindings: { SetupTrackStates } }
const scanPhase = { strings: ["SiteAuditProgressSnapshot['phase']"] }
const terminal = value => `(${value} === "completed" || ${value} === "failed" || ${value} === "partial" || ${value} === "cancelled")`
const assessment = { strings: ['ConversionIntegrityWorkspaceState'] }
const assessed = '(state === "statically-consistent" || state === "runtime-unverified" || state === "observed")'
const configured = '(state !== "not-configured" && state !== "contract-selection-required")'
const runtime = '(step !== "configured" && step !== "static")'
const failedRead = '(input.canWrite && input.readError && !input.refreshing)'
const unsettled = '(input.canWrite && (input.refreshing || input.providerReady === undefined || (input.loadingInputs && !input.hasInputs)))'
const prerequisites = '(input.providerReady === true && input.hasInputs && !input.draftRequiresPublication)'
const classification = { strings: ["ReportEvidence['classification']"] }
const membership = { strings: ['AdvancedMeasurementGroupMembershipStatus'] }
const legacy = '(status.activePlanSchemaVersion !== null && status.activePlanSchemaVersion < 2)'
const advanced = '(status.activePlanSchemaVersion !== null && status.activePlanSchemaVersion >= 2)'
const noAssessment = '(input.answerMentioned === undefined || input.answerMentioned === null)'
const hasMentionState = '(input.mentionState === "mentioned" || input.mentionState === "not-mentioned" || input.mentionState === "pending")'
const legacyMention = `(${noAssessment} && !${hasMentionState})`

export const dashboardRules = [
  rule('lib/evidence-slot.ts', 'consensusModel', [
    'prior === undefined ==> outcome === next',
    '(outcome !== null) === (next !== null && (prior === undefined || prior === next))',
    'outcome === null || outcome === next',
    'prior === null ==> outcome === null',
  ], { output: 'string | null' }),
  rule(project, 'awaitingMeasurementMode', [
    '!outcome === (hasSetup || hasPlan || (!loadingSetup && !loadingPlan))',
  ]),
  rule(project, 'citationGapBase', [
    'outcome + queryCounts.citationNotMeasured === queryCounts.total',
  ]),
  rule('lib/ai-visibility-provider-readiness.ts', 'selectedProviderReadiness', [
    '(outcome === false) === (api === false && cdp === false)',
    '(outcome === true) === (api === true || cdp === true)',
    '(outcome === undefined) === ((api === undefined || cdp === undefined) && api !== true && cdp !== true)',
  ], { output: 'boolean | undefined' }),
  rule(project, 'sweepReadiness', [
    `(outcome === "failed") === ${failedRead}`,
    `(outcome === "pending") === (!${failedRead} && ${unsettled})`,
    `(outcome === "ready") === (!${failedRead} && !${unsettled} && ${prerequisites})`,
    `(outcome === "setup") === (!${failedRead} && !${unsettled} && !${prerequisites})`,
  ]),
  rule(project, 'sweepPreviewAllowsStart', [
    '!outcome === (canStart !== true || pending || failed)',
  ]),
  rule(project, 'canConfirmProjectSweep', [
    '!outcome === (input.confirmationProject !== input.projectName || !input.canWrite || !input.showVisibilityChecks || input.managed || input.pending || input.active || input.onHold || !input.ready)',
  ]),
  rule(research, 'researchAccessAllowed', [
    'historyError ? !outcome : true',
    'reported === undefined ? outcome === (!historyError && (canWrite || grantedViewer)) : outcome === (!historyError && reported === true)',
  ]),
  rule(research, 'canRunResearch', [
    '!outcome === (!input.allowed || input.embedded || input.pending || !input.settingsReady || !input.projectReady || !input.engineSelected || input.setupErrors !== 0 || input.rowErrors !== 0 || (input.repeat && !input.hasPreview))',
  ]),
  rule('lib/measurement-view-url.ts', 'shouldResetMeasurementView', [
    '!outcome === (previous === null || next === null || previous === next)',
  ]),
  // Only a published plan changes the surface. A draft can change the next action.
  rule(portfolio, 'resolveAdvancedMeasurementMode', [
    '(outcome.surface === "simple-overview") === (status.activePlanSchemaVersion === null)',
    `(outcome.surface === "advanced-overview-v1") === ${legacy}`,
    `(outcome.surface === "advanced-overview") === ${advanced}`,
    `(outcome.setupAction === "republish") === ${legacy}`,
    `(outcome.setupAction === "continue") === (status.hasDraft && !${legacy})`,
    `(outcome.setupAction === "edit") === (!status.hasDraft && ${advanced})`,
    '(outcome.setupAction === "set-up") === (!status.hasDraft && status.activePlanSchemaVersion === null)',
  ], { output: 'AdvancedMeasurementMode', strings: ['AdvancedMeasurementSurface', 'AdvancedMeasurementSetupAction'] }),
  rule(portfolio, 'evidenceKind', [
    '(outcome === "this-property") === (classification === "assigned")',
    '(outcome === "another-property") === (classification === "sibling")',
    '(outcome === "owned-unassigned") === (classification === "ownedUnmapped")',
    '(outcome === "multiple-properties") === (classification === "ambiguous")',
    '(outcome === "external") === (classification === "external")',
    'outcome === "this-property" || outcome === "another-property" || outcome === "owned-unassigned" || outcome === "multiple-properties" || outcome === "external" || outcome === "invalid-url"',
  ], classification),
  rule(portfolio, 'evidenceTone', [
    '(outcome === "positive") === (classification === "assigned")',
    '(outcome === "neutral") === (classification === "external")',
    '(outcome === "negative") === (classification === "invalid")',
    'outcome === "positive" || outcome === "neutral" || outcome === "negative" || outcome === "caution"',
  ], classification),
  rule(review, 'isViewer', [
    'outcome === (access === "viewer")',
  ], { strings: ['AdvancedMeasurementAccess'], id: 'measurementReviewViewer' }),
  rule(review, 'membershipTone', [
    '(outcome === "positive") === (status === "matched")',
    '(outcome === "neutral") === (status === "duplicate")',
    '(outcome === "caution") === (status === "ambiguous" || status === "proposed" || status === "excluded")',
    'outcome === "positive" || outcome === "neutral" || outcome === "negative" || outcome === "caution"',
  ], membership),
  rule('lib/onboarding-telemetry.ts', 'onboardingSystemBlockReason', [
    '(outcome === "api_unavailable") === !input.apiReady',
    '(outcome === "database_unavailable") === (input.apiReady && input.databaseConfigured === false)',
    '(outcome === "worker_unavailable") === (input.apiReady && input.databaseConfigured !== false && !input.workerReady)',
    '(outcome === "no_provider") === (input.apiReady && input.databaseConfigured !== false && input.workerReady && !input.providerReady)',
    '(outcome === undefined) === (input.apiReady && input.databaseConfigured !== false && input.workerReady && input.providerReady)',
  ], { output: 'string | undefined' }),
  rule(setup, 'isActive', [
    'outcome === (state === "running" || state === "queued")',
  ], { ...setupState, id: 'setupTrackActive' }),
  rule(setup, 'needsStart', [
    'outcome === (state === "cancelled" || state === "not_started" || state === "failed")',
  ], { ...setupState, id: 'setupTrackNeedsStart' }),
  rule('components/setup/SetupTracker.tsx', 'setupRowMark', [
    'state === "partial" || state === "completed" ? outcome === "done" : true',
    'state === "queued" || state === "running" ? outcome === "active" : true',
    'state === "not_started" || state === "cancelled" ? outcome === "idle" : true',
    'state === "failed" ? outcome === "attention" : true',
  ], setupState),

  // Polling stops on the same terminal states that release exact-run evidence.
  rule('lib/run-tracker-store.ts', 'isTerminalRunStatus', [`outcome === ${terminal('status')}`]),
  rule('lib/run-tracker-store.ts', 'trackedRunExpired', [
    'present ? !outcome : true',
    'trackedAt === undefined ? outcome === (!present && now >= staleMs) : outcome === (!present && now >= trackedAt + staleMs)',
  ]),
  rule(scan, 'isTerminalSiteAuditPhase', [`outcome === ${terminal('phase')}`], scanPhase),
  rule(scan, 'isActiveSiteAuditPhase', [
    'outcome === (phase === "checking" || phase === "discovering" || phase === "arranging-map" || phase === "queued")',
  ], scanPhase),
  rule(scan, 'deferScanEvidence', [
    '!outcome === (!input.unpublished && !input.active && !input.pending && (!input.needsAuthority || !input.failedRead))',
  ]),
  rule(scan, 'scanTone', [
    '(outcome === "positive") === (status === "completed")',
    '(outcome === "negative") === (status === "failed" || status === "cancelled")',
    '(outcome === "caution") === (status === "queued" || status === "running" || status === "partial")',
    'outcome === "neutral" || outcome === "positive" || outcome === "negative" || outcome === "caution"',
  ]),
  rule('lib/tone-helpers.ts', 'toneFromRunStatus', [
    '(outcome === "positive") === (status === "completed")',
    '(outcome === "negative") === (status === "failed")',
    '(outcome === "caution") === (status === "partial" || status === "cancelled")',
    'outcome === "positive" || outcome === "neutral" || outcome === "negative" || outcome === "caution"',
  ], { strings: ["RunListItemVm['status']"] }),
  rule('lib/tone-helpers.ts', 'toneFromCitationState', [
    '(outcome === "positive") === (state === "cited")',
    '(outcome === "negative") === (state === "lost")',
    '(outcome === "caution") === (state === "emerging" || state === "not-cited")',
    'outcome === "positive" || outcome === "neutral" || outcome === "negative" || outcome === "caution"',
  ], { strings: ["CitationInsightVm['citationState']"] }),

  // The unclassified bucket stays distinct from both classified populations.
  rule(evidence, 'queryClassLabel', [
    '(outcome === "Branded") === (queryClass === "branded")',
    '(outcome === "Non-brand") === (queryClass === "non-brand")',
    'outcome === "Unclassified" || outcome === "Branded" || outcome === "Non-brand"',
  ], { strings: ['QueryClass'] }),
  rule(evidence, 'queryClassRank', [
    '(outcome === 0) === (queryClass === "non-brand")',
    '(outcome === 1) === (queryClass === "branded")',
    'outcome >= 0',
    'outcome <= 2',
  ], { strings: ['QueryClass'] }),
  rule('lib/evidence-slot.ts', 'preferIncomingAnswer', [
    'previous === "mentioned" ==> !outcome',
    'previous !== "mentioned" && incoming === "mentioned" ==> outcome',
    'incoming !== "mentioned" ==> (outcome === (incoming === "not-mentioned" && previous !== "mentioned" && previous !== "not-mentioned"))',
  ], { strings: ['MentionDisplayStatus'], bindings: { MentionStates } }),
  rule('lib/mention-display-status.ts', 'mentionDisplayStatus', [
    'input.answerMentioned === true ==> outcome === "mentioned"',
    'input.answerMentioned === false ==> outcome === "not-mentioned"',
    `${noAssessment} && ${hasMentionState} ==> outcome === input.mentionState`,
    `${legacyMention} && input.visibilityState === "visible" ==> outcome === "mentioned"`,
    `${legacyMention} && input.visibilityState === "not-visible" ==> outcome === "not-mentioned"`,
    `${legacyMention} && input.visibilityState === "pending" ==> outcome === "pending"`,
    `(outcome === "unmeasured") === (${legacyMention} && input.visibilityState !== "visible" && input.visibilityState !== "not-visible" && input.visibilityState !== "pending")`,
  ], { bindings: { MentionStates, VisibilityStates } }),
  rule('lib/mention-display-status.ts', 'mentionDisplayTransition', [
    '(outcome === "new") === (transition === "new" && (status === "mentioned" || status === "not-mentioned"))',
    '(outcome === "emerging") === (transition === "emerging" && status === "mentioned")',
    '(outcome === "lost") === (transition === "lost" && status === "not-mentioned")',
    '(outcome === "mentioned") === (status === "mentioned" && transition !== "new" && transition !== "emerging")',
    '(outcome === "not-mentioned") === (status === "not-mentioned" && transition !== "new" && transition !== "lost")',
    '(outcome === "pending") === (status === "pending")',
    '(outcome === "unmeasured") === (status !== "mentioned" && status !== "not-mentioned" && status !== "pending")',
  ], { strings: ['MentionDisplayStatus'], bindings: { MentionStates, MentionTransitions } }),
  rule(evidence, 'deriveStateForMode', [
    'mode === "citations" ==> outcome === citationState',
    'mode === "mentions" ==> (outcome === "cited") === (mention === "mentioned")',
    'mode === "mentions" ==> (outcome === "not-cited") === (mention === "not-mentioned")',
    'mode === "mentions" ==> (outcome === "pending" || outcome === "cited" || outcome === "not-cited")',
  ], { strings: ['CoverageMode', 'MentionDisplayStatus'], bindings: { CitationStates, MentionStates } }),

  // A declared conversion can still lack both a valid static check and a runtime observation.
  rule(integrity, 'evidenceStepTone', [
    `(outcome === "positive") === ((step === "configured" && ${configured}) || (step === "static" && ${assessed}) || (${runtime} && state === "observed"))`,
    `(outcome === "caution") === ((step === "static" && state === "configured") || (${runtime} && state === "runtime-unverified"))`,
    '(outcome === "negative") === (step === "static" && (state === "assessment-unavailable" || state === "static-mismatch"))',
    'outcome === "neutral" || outcome === "positive" || outcome === "caution" || outcome === "negative"',
  ], assessment),
  rule(integrity, 'evidenceStepLabel', [
    `(outcome === "Declared") === (step === "configured" && ${configured})`,
    '(outcome === "Not declared") === (step === "configured" && state === "not-configured")',
    '(outcome === "Choose conversion") === (step === "configured" && state === "contract-selection-required")',
    `(outcome === "Consistent") === (step === "static" && ${assessed})`,
    '(outcome === "Checking") === (step === "static" && state === "assessment-loading")',
    '(outcome === "Mismatch") === (step === "static" && state === "static-mismatch")',
    '(outcome === "Unavailable") === (step === "static" && state === "assessment-unavailable")',
    '(outcome === "Needs review") === (step === "static" && state === "configured")',
    `(outcome === "Observed") === (${runtime} && state === "observed")`,
    `(outcome === "Not observed") === (${runtime} && state === "runtime-unverified")`,
    'outcome === "Not checked" || outcome === "Observed" || outcome === "Not observed" || outcome === "Declared" || outcome === "Not declared" || outcome === "Choose conversion" || outcome === "Consistent" || outcome === "Checking" || outcome === "Mismatch" || outcome === "Unavailable" || outcome === "Needs review"',
  ], assessment),
]
