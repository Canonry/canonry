import { parseSignature } from './translate.mjs'

function rule(file, name, ensures, options = {}) {
  return { file: 'apps/web/src/' + file, ...parseSignature(name), ensures, ...options }
}

const setup = 'pages/ProjectSetupTracker.tsx'
const project = 'pages/ProjectPage.tsx'
const research = 'components/project/ResearchQueriesSection.tsx'
const portfolio = 'components/project/advanced-measurement/model.ts'
const review = 'components/project/advanced-measurement/SetupQueriesGroupsReview.tsx'
const scan = 'components/project/SiteHealthSection.tsx'
const evidence = 'components/project/EvidenceTable.tsx'
const integrity = 'components/project/ConversionIntegritySection.tsx'
const setupState = { strings: ['SetupTrackState'] }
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
  rule('lib/evidence-slot.ts', 'consensusModel(prior, next)', [
    'prior === undefined ==> outcome === next',
    '(outcome !== null) === (next !== null && (prior === undefined || prior === next))',
    'outcome === null || outcome === next',
    'prior === null ==> outcome === null',
  ], { output: 'string | null' }),
  rule(project, 'awaitingMeasurementMode(hasSetup, hasPlan, loadingSetup, loadingPlan)', [
    '!outcome === (hasSetup || hasPlan || (!loadingSetup && !loadingPlan))',
  ]),
  rule(project, 'citationGapBase(queryCounts)', [
    'outcome + queryCounts.citationNotMeasured === queryCounts.total',
  ]),
  rule('lib/ai-visibility-provider-readiness.ts', 'selectedProviderReadiness(api, cdp)', [
    '(outcome === false) === (api === false && cdp === false)',
    '(outcome === true) === (api === true || cdp === true)',
    '(outcome === undefined) === ((api === undefined || cdp === undefined) && api !== true && cdp !== true)',
  ], { output: 'boolean | undefined' }),
  rule(project, 'sweepReadiness(input)', [
    `(outcome === "failed") === ${failedRead}`,
    `(outcome === "pending") === (!${failedRead} && ${unsettled})`,
    `(outcome === "ready") === (!${failedRead} && !${unsettled} && ${prerequisites})`,
    `(outcome === "setup") === (!${failedRead} && !${unsettled} && !${prerequisites})`,
  ]),
  rule(project, 'sweepPreviewAllowsStart(canStart, pending, failed)', [
    '!outcome === (canStart !== true || pending || failed)',
  ]),
  rule(project, 'canConfirmProjectSweep(input)', [
    '!outcome === (input.confirmationProject !== input.projectName || !input.canWrite || !input.showVisibilityChecks || input.managed || input.pending || input.active || input.onHold || !input.ready)',
  ]),
  rule(research, 'researchAccessAllowed(reported, canWrite, grantedViewer, historyError)', [
    'historyError ? !outcome : true',
    'reported === undefined ? outcome === (!historyError && (canWrite || grantedViewer)) : outcome === (!historyError && reported === true)',
  ]),
  rule(research, 'canRunResearch(input)', [
    '!outcome === (!input.allowed || input.embedded || input.pending || !input.settingsReady || !input.projectReady || !input.engineSelected || input.setupErrors !== 0 || input.rowErrors !== 0 || (input.repeat && !input.hasPreview))',
  ]),
  rule('lib/measurement-view-url.ts', 'shouldResetMeasurementView(previous, next)', [
    '!outcome === (previous === null || next === null || previous === next)',
  ]),
  // Only a published plan changes the surface. A draft can change the next action.
  rule(portfolio, 'resolveAdvancedMeasurementMode(status)', [
    '(outcome.surface === "simple-overview") === (status.activePlanSchemaVersion === null)',
    `(outcome.surface === "advanced-overview-v1") === ${legacy}`,
    `(outcome.surface === "advanced-overview") === ${advanced}`,
    `(outcome.setupAction === "republish") === ${legacy}`,
    `(outcome.setupAction === "continue") === (status.hasDraft && !${legacy})`,
    `(outcome.setupAction === "edit") === (!status.hasDraft && ${advanced})`,
    '(outcome.setupAction === "set-up") === (!status.hasDraft && status.activePlanSchemaVersion === null)',
  ], { output: 'AdvancedMeasurementMode', strings: ['AdvancedMeasurementSurface', 'AdvancedMeasurementSetupAction'] }),
  rule(portfolio, 'evidenceKind(classification)', [
    '(outcome === "this-property") === (classification === "assigned")',
    '(outcome === "another-property") === (classification === "sibling")',
    '(outcome === "owned-unassigned") === (classification === "ownedUnmapped")',
    '(outcome === "multiple-properties") === (classification === "ambiguous")',
    '(outcome === "external") === (classification === "external")',
    'outcome === "this-property" || outcome === "another-property" || outcome === "owned-unassigned" || outcome === "multiple-properties" || outcome === "external" || outcome === "invalid-url"',
  ], classification),
  rule(portfolio, 'evidenceTone(classification)', [
    '(outcome === "positive") === (classification === "assigned")',
    '(outcome === "neutral") === (classification === "external")',
    '(outcome === "negative") === (classification === "invalid")',
    'outcome === "positive" || outcome === "neutral" || outcome === "negative" || outcome === "caution"',
  ], classification),
  rule(review, 'isViewer(access)', [
    'outcome === (access === "viewer")',
  ], { strings: ['AdvancedMeasurementAccess'], id: 'measurementReviewViewer' }),
  rule(review, 'membershipTone(status)', [
    '(outcome === "positive") === (status === "matched")',
    '(outcome === "neutral") === (status === "duplicate")',
    '(outcome === "caution") === (status === "ambiguous" || status === "proposed" || status === "excluded")',
    'outcome === "positive" || outcome === "neutral" || outcome === "negative" || outcome === "caution"',
  ], membership),
  rule('lib/onboarding-telemetry.ts', 'onboardingSystemBlockReason(input)', [
    '(outcome === "api_unavailable") === !input.apiReady',
    '(outcome === "database_unavailable") === (input.apiReady && input.databaseConfigured === false)',
    '(outcome === "worker_unavailable") === (input.apiReady && input.databaseConfigured !== false && !input.workerReady)',
    '(outcome === "no_provider") === (input.apiReady && input.databaseConfigured !== false && input.workerReady && !input.providerReady)',
    '(outcome === undefined) === (input.apiReady && input.databaseConfigured !== false && input.workerReady && input.providerReady)',
  ], { output: 'string | undefined' }),
  rule(setup, 'isActive(state)', [
    'outcome === (state === "running" || state === "queued")',
  ], { ...setupState, id: 'setupTrackActive' }),
  rule(setup, 'needsStart(state)', [
    'outcome === (state === "cancelled" || state === "not_started" || state === "failed")',
  ], { ...setupState, id: 'setupTrackNeedsStart' }),
  rule(setup, 'canScheduleInSetup(canWrite, visibilityManaged, scanManaged, isAdmin)', [
    'outcome === (canWrite && (!visibilityManaged || !(scanManaged && !isAdmin)))',
  ]),
  rule(setup, 'setupScheduleKind(scanHasResult, aiHasResult, scanScheduled, checkScheduled, visibilityManaged, scanManaged, isAdmin)', [
    '(outcome === "site-audit") === (!(scanManaged && !isAdmin) && !(checkScheduled && !visibilityManaged) && (scanScheduled || (scanHasResult && !aiHasResult) || visibilityManaged))',
    'outcome === "site-audit" || outcome === undefined',
    // "Change" opens a job that repeats whenever this account may change one that does.
    '(checkScheduled && !visibilityManaged) || (scanScheduled && !(scanManaged && !isAdmin)) ? (outcome === "site-audit" ? scanScheduled : checkScheduled) : true',
  ], { output: 'string | undefined' }),
  rule('components/shared/NextSteps.tsx', 'inlineLocalAgentAllowed(hasWorkflow, showLocalAgentSetup, isLoopback, embed, demo)', [
    'outcome === (hasWorkflow && showLocalAgentSetup && isLoopback && !embed && !demo)',
  ]),
  rule('components/shared/NextSteps.tsx', 'canWriteFromNextSteps(canWrite, embed, demo)', [
    'outcome === (canWrite && !embed && !demo)',
  ]),
  rule('components/shared/NextSteps.tsx', 'canSetUpSeoInSetup(canWrite, isAdmin, showLocalAgentSetup, managedDashboard)', [
    'outcome === (canWrite && isAdmin && showLocalAgentSetup && !managedDashboard)',
  ]),
  rule('pages/ProjectSetupTracker.tsx', 'anyScanFinished(setupComplete, latestScanFinished, hasFirstResult, aiHasResult)', [
    'outcome === (setupComplete || latestScanFinished || (hasFirstResult && !aiHasResult))',
  ]),
  // A prompt never reads a result that does not exist, starts work already under
  // way, or asks a viewer to start any.
  rule('pages/ProjectSetupTracker.tsx', 'auditWorkflow(canWrite, scanActive, scanHasResult, scanScoredNothing)', [
    '(outcome === "diagnose") === scanScoredNothing',
    '(outcome === "inspect") === (scanHasResult && !scanScoredNothing)',
    '(outcome === "run") === (canWrite && !scanActive && !scanHasResult && !scanScoredNothing)',
    '(outcome === null) === (!scanHasResult && !scanScoredNothing && (!canWrite || scanActive))',
  ], { output: 'string | null' }),
  rule('pages/ProjectSetupTracker.tsx', 'visibilityWorkflow(canWrite, checkActive, aiHasResult, needsQueries)', [
    '(outcome === "review-gaps") === (canWrite && aiHasResult)',
    '(outcome === "summarize") === (!canWrite && aiHasResult)',
    '(outcome === "suggest-queries") === (canWrite && !checkActive && !aiHasResult && needsQueries)',
    '(outcome === "first-check") === (canWrite && !checkActive && !aiHasResult && !needsQueries)',
    '(outcome === null) === (!aiHasResult && (!canWrite || checkActive))',
  ], { output: 'string | null' }),
  // Weekly work is offered only to someone who may save it, for a result worth
  // repeating, while nothing repeats it yet.
  rule('pages/ProjectSetupTracker.tsx', 'repeatState(reported, managed, scheduled, enabled, canWrite, worthRepeating)', [
    '(outcome === "on") === (reported && !managed && scheduled && enabled)',
    '(outcome === "paused") === (reported && !managed && scheduled && !enabled)',
    '(outcome === "offer") === (reported && !managed && !scheduled && canWrite && worthRepeating)',
    '(outcome === null) === (!reported || managed || (!scheduled && !(canWrite && worthRepeating)))',
  ], { output: 'string | null' }),
  // A model is replaced where the check reads it: a published plan pins its own.
  rule('pages/ProjectSetupTracker.tsx', 'modelChosenBy(advanced, routed, projectModel)', [
    '(outcome === "connection") === (!routed && !projectModel)',
    '(outcome === "plan") === (advanced && (routed || projectModel))',
    '(outcome === "project") === (!advanced && (routed || projectModel))',
  ], { output: 'string' }),
  rule('components/project/ScheduleSection.tsx', 'isManagedScheduleReadOnly(managed, isSiteAudit, isAdmin)', [
    'outcome === (managed && !(isSiteAudit && isAdmin))',
  ]),
  rule('components/setup/SetupTracker.tsx', 'setupRowMark(state)', [
    'state === "partial" || state === "completed" ? outcome === "done" : true',
    'state === "queued" || state === "running" ? outcome === "active" : true',
    'state === "not_started" || state === "cancelled" ? outcome === "idle" : true',
    'state === "failed" ? outcome === "attention" : true',
    // TypeScript allows no other state; the exhaustive fallback returns it unchanged.
    '!(state in ["partial", "completed", "queued", "running", "not_started", "cancelled", "failed"]) ==> outcome === state',
  ], setupState),

  // Polling stops on the same terminal states that release exact-run evidence.
  rule('lib/run-tracker-store.ts', 'isTerminalRunStatus(status)', [`outcome === ${terminal('status')}`]),
  rule('lib/run-tracker-store.ts', 'trackedRunExpired(present, trackedAt, now, staleMs)', [
    'present ? !outcome : true',
    'trackedAt === undefined ? outcome === (!present && now >= staleMs) : outcome === (!present && now >= trackedAt + staleMs)',
  ]),
  rule(scan, 'isTerminalSiteAuditPhase(phase)', [`outcome === ${terminal('phase')}`], scanPhase),
  rule(scan, 'isActiveSiteAuditPhase(phase)', [
    'outcome === (phase === "checking" || phase === "discovering" || phase === "arranging-map" || phase === "queued")',
  ], scanPhase),
  rule(scan, 'deferScanEvidence(input)', [
    '!outcome === (!input.unpublished && !input.active && !input.pending && (!input.needsAuthority || !input.failedRead))',
  ]),
  rule(scan, 'scanTone(status)', [
    '(outcome === "positive") === (status === "completed")',
    '(outcome === "negative") === (status === "failed" || status === "cancelled")',
    '(outcome === "caution") === (status === "queued" || status === "running" || status === "partial")',
    'outcome === "neutral" || outcome === "positive" || outcome === "negative" || outcome === "caution"',
  ]),
  rule('lib/tone-helpers.ts', 'toneFromRunStatus(status)', [
    '(outcome === "positive") === (status === "completed")',
    '(outcome === "negative") === (status === "failed")',
    '(outcome === "caution") === (status === "partial" || status === "cancelled")',
    'outcome === "positive" || outcome === "neutral" || outcome === "negative" || outcome === "caution"',
  ], { strings: ["RunListItemVm['status']"] }),
  rule('lib/tone-helpers.ts', 'toneFromCitationState(state)', [
    '(outcome === "positive") === (state === "cited")',
    '(outcome === "negative") === (state === "lost")',
    '(outcome === "caution") === (state === "emerging" || state === "not-cited")',
    'outcome === "positive" || outcome === "neutral" || outcome === "negative" || outcome === "caution"',
  ], { strings: ["CitationInsightVm['citationState']"] }),

  // The unclassified bucket stays distinct from both classified populations.
  rule(evidence, 'queryClassLabel(queryClass)', [
    '(outcome === "Branded") === (queryClass === "branded")',
    '(outcome === "Non-brand") === (queryClass === "non-brand")',
    'outcome === "Unclassified" || outcome === "Branded" || outcome === "Non-brand"',
  ], { strings: ['QueryClass'] }),
  rule(evidence, 'queryClassRank(queryClass)', [
    '(outcome === 0) === (queryClass === "non-brand")',
    '(outcome === 1) === (queryClass === "branded")',
    'outcome >= 0',
    'outcome <= 2',
  ], { strings: ['QueryClass'] }),
  rule('lib/evidence-slot.ts', 'preferIncomingAnswer(previous, incoming)', [
    'previous === "mentioned" ==> !outcome',
    'previous !== "mentioned" && incoming === "mentioned" ==> outcome',
    'incoming !== "mentioned" ==> (outcome === (incoming === "not-mentioned" && previous !== "mentioned" && previous !== "not-mentioned"))',
  ], { strings: ['MentionDisplayStatus'] }),
  rule('lib/mention-display-status.ts', 'mentionDisplayStatus(input)', [
    'input.answerMentioned === true ==> outcome === "mentioned"',
    'input.answerMentioned === false ==> outcome === "not-mentioned"',
    `${noAssessment} && ${hasMentionState} ==> outcome === input.mentionState`,
    `${legacyMention} && input.visibilityState === "visible" ==> outcome === "mentioned"`,
    `${legacyMention} && input.visibilityState === "not-visible" ==> outcome === "not-mentioned"`,
    `${legacyMention} && input.visibilityState === "pending" ==> outcome === "pending"`,
    `(outcome === "unmeasured") === (${legacyMention} && input.visibilityState !== "visible" && input.visibilityState !== "not-visible" && input.visibilityState !== "pending")`,
  ], ),
  rule('lib/mention-display-status.ts', 'mentionDisplayTransition(status, transition)', [
    '(outcome === "new") === (transition === "new" && (status === "mentioned" || status === "not-mentioned"))',
    '(outcome === "emerging") === (transition === "emerging" && status === "mentioned")',
    '(outcome === "lost") === (transition === "lost" && status === "not-mentioned")',
    '(outcome === "mentioned") === (status === "mentioned" && transition !== "new" && transition !== "emerging")',
    '(outcome === "not-mentioned") === (status === "not-mentioned" && transition !== "new" && transition !== "lost")',
    '(outcome === "pending") === (status === "pending")',
    '(outcome === "unmeasured") === (status !== "mentioned" && status !== "not-mentioned" && status !== "pending")',
  ], { strings: ['MentionDisplayStatus'] }),
  rule(evidence, 'deriveStateForMode(citationState, mention, mode)', [
    'mode === "citations" ==> outcome === citationState',
    'mode !== "citations" ==> (outcome === "cited") === (mention === "mentioned")',
    'mode !== "citations" ==> (outcome === "not-cited") === (mention === "not-mentioned")',
    'mode !== "citations" ==> (outcome === "pending" || outcome === "cited" || outcome === "not-cited")',
  ], { strings: ['CoverageMode', 'MentionDisplayStatus'] }),

  // A declared conversion can still lack both a valid static check and a runtime observation.
  rule(integrity, 'evidenceStepTone(step, state)', [
    `(outcome === "positive") === ((step === "configured" && ${configured}) || (step === "static" && ${assessed}) || (${runtime} && state === "observed"))`,
    `(outcome === "caution") === ((step === "static" && state === "configured") || (${runtime} && state === "runtime-unverified"))`,
    '(outcome === "negative") === (step === "static" && (state === "assessment-unavailable" || state === "static-mismatch"))',
    'outcome === "neutral" || outcome === "positive" || outcome === "caution" || outcome === "negative"',
  ], assessment),
  rule(integrity, 'evidenceStepLabel(step, state)', [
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
