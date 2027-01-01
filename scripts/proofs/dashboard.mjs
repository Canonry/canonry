import { parseSignature } from './translate.mjs'

function rule(file, name, ensures, options = {}) {
  return { file: 'apps/web/src/' + file, ...parseSignature(name), ensures, ...options }
}

const setup = 'pages/ProjectSetupTracker.tsx'
const project = 'pages/ProjectPage.tsx'
const research = 'components/project/ResearchQueriesSection.tsx'
const portfolio = 'components/project/advanced-measurement/model.ts'
const setupSteps = 'components/project/advanced-measurement/setup-steps.ts'
const setupStep = { strings: ['AdvancedMeasurementSetupStep'] }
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
const membership = { strings: ['GroupMembershipMatchStatus'] }
const legacy = '(status.activePlanSchemaVersion !== null && status.activePlanSchemaVersion < 2)'
const advanced = '(status.activePlanSchemaVersion !== null && status.activePlanSchemaVersion >= 2)'
const accountDecides = '(account === "signed-in" || account === "signed-out")'
const noAssessment = '(input.answerMentioned === undefined || input.answerMentioned === null)'
const hasMentionState = '(input.mentionState === "mentioned" || input.mentionState === "not-mentioned" || input.mentionState === "pending")'
const legacyMention = `(${noAssessment} && !${hasMentionState})`

export const dashboardRules = [
  // The account answer wins. Otherwise a shared session opens only after its access check,
  // or with an embed's own read-only key, and no answer never leads to a form. Only a browser
  // that the server lets in without a password is signed in by itself. "Signed out"
  // is no answer while the account read is missing: an install with accounts says it to everyone.
  rule('components/auth/gate-step.ts', 'gateStep(account, session, embed, setupLink)', [
    '(outcome === "open-account") === (account === "signed-in")',
    '(outcome === "account-form") === (account === "signed-out")',
    `(outcome === "open-embed") === (!${accountDecides} && session === "signed-in" && embed)`,
    `(outcome === "check-access") === (!${accountDecides} && session === "signed-in" && !embed)`,
    `(outcome === "use-setup-link") === (!${accountDecides} && (session === "first-run" || session === "local") && setupLink)`,
    `(outcome === "open-locally") === (!${accountDecides} && session === "local" && !setupLink)`,
    `(outcome === "setup-form") === (!${accountDecides} && session === "first-run" && !setupLink)`,
    `(outcome === "ask-again") === (!${accountDecides} && (session === "none" || (session === "signed-out" && account === "none")))`,
    `(outcome === "password-form") === (!${accountDecides} && !(session in ["none", "signed-in", "local", "first-run"]) && !(session === "signed-out" && account === "none"))`,
  ], { strings: ['AccountAnswer', 'SessionAnswer'] }),
  // A Rankings update is paid for. The empty page offers it only when it can also save the settings and read the site.
  rule('components/project/SeoDataSection.tsx', 'mayUpdateRankings(isAdmin, canRun, embedded, publicDemo)', [
    'outcome ==> isAdmin && canRun',
    'embedded || publicDemo ==> !outcome',
    'isAdmin && canRun && !embedded && !publicDemo ==> outcome',
  ]),
  // Overview offers to add a project and to connect a source only to people the server lets do it.
  rule('pages/OverviewPage.tsx', 'mayChange(needsAdmin, isAdmin, canWrite, embedded, publicDemo)', [
    'outcome ==> canWrite && !embedded && !publicDemo',
    'outcome && needsAdmin ==> isAdmin',
    'canWrite && !embedded && !publicDemo && (isAdmin || !needsAdmin) ==> outcome',
  ]),
  // Overview prints a number only for days Search Console gave, and never says a source is missing
  // or empty while that is still being read.
  rule('pages/OverviewPage.tsx', 'impressionsState(loading, connected, failed, hasDays, synced)', [
    '(outcome === "loading") === loading',
    '(outcome === "not-connected") === (!loading && connected === false)',
    '(outcome === "failed") === (!loading && connected !== false && failed)',
    '(outcome === "shown") === (!loading && connected !== false && !failed && hasDays)',
    '(outcome === "not-synced") === (!loading && connected === true && !failed && !hasDays && !synced)',
    '(outcome === "no-data") === (!loading && connected !== false && !failed && !hasDays && (connected === null || synced))',
  ], { strings: ['ImpressionsState'] }),
  // One reason is enough to claim no change: nothing before to compare with, days that are missing, a site nobody
  // searched for lately, or updates that stopped.
  rule('pages/OverviewPage.tsx', 'showsImpressionsChange(periodBefore, coversDays, quiet, stopped)', [
    '!periodBefore || !coversDays ==> !outcome',
    'quiet || stopped ==> !outcome',
    'periodBefore && coversDays && !quiet && !stopped ==> outcome',
  ]),
  rule('components/project/RankingsSetup.tsx', 'rankingsStart(mayUpdate, canWrite, hasSite, hasSource)', [
    '(outcome === "start") === (mayUpdate && canWrite && hasSite && hasSource)',
    '(outcome === "add-account") === (mayUpdate && canWrite && !(hasSite && hasSource))',
    '(outcome === "ask-administrator") === !(mayUpdate && canWrite)',
  ]),
  rule('lib/evidence-slot.ts', 'consensusModel(prior, next)', [
    'prior === undefined ==> outcome === next',
    '(outcome !== null) === (next !== null && (prior === undefined || prior === next))',
    'outcome === null || outcome === next',
    'prior === null ==> outcome === null',
  ], { output: 'string | null' }),
  rule(project, 'awaitingMeasurementMode(hasSetup, hasPlan, loadingSetup, loadingPlan)', [
    '!outcome === (hasSetup || hasPlan || (!loadingSetup && !loadingPlan))',
  ]),
  rule('pages/CompetitorsPage.tsx', 'competitorAddTarget(canManage, planKnown, advanced, marketPicked)', [
    // A shared-list write is only ever for a site known to have no Advanced plan.
    '(outcome === "project") === (canManage && planKnown && !advanced)',
    '(outcome === "market") === (canManage && planKnown && advanced && marketPicked)',
    'outcome === "project" || outcome === "market" || outcome === "none"',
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
  // A setup opens on work that is left, and never on a step that the step line keeps closed.
  rule(setupSteps, 'initialStepFor(setup, isPublished)', [
    '(outcome === "import") === !setup.hasPages',
    '(outcome === "queries") === (setup.hasPages && !setup.hasUndecided && setup.hasIncluded && !setup.hasAssignments)',
    '(outcome === "review") === (setup.hasPages && !setup.hasUndecided && setup.hasIncluded && setup.hasAssignments && !isPublished)',
    'outcome === "import" || outcome === "properties" || outcome === "queries" || outcome === "review"',
  ], setupStep),
  // Someone else's change moves the operator back only as far as what is left in the setup needs.
  rule(setupSteps, 'recoveredStepFor(setup, current)', [
    '(outcome === "import") === (!setup.hasPages || current === "import")',
    '(outcome === "properties") === (setup.hasPages && current !== "import" && (current === "properties" || !setup.hasIncluded))',
    '(outcome === "review") === (setup.hasPages && setup.hasIncluded && setup.hasAssignments && current === "review")',
    '(outcome === "queries") === (setup.hasPages && setup.hasIncluded && (current === "queries" || (current === "review" && !setup.hasAssignments)))',
    'outcome === current || outcome === "import" || outcome === "properties" || outcome === "queries"',
  ], setupStep),
  rule('components/project/advanced-measurement/GroupMembershipImport.tsx', 'membershipTone(status)', [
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
  rule(scan, 'scanStepIndex(phase)', [
    '(outcome === 1) === (phase === "checking")',
    '(outcome === 2) === (phase === "arranging-map")',
    '(outcome === 0) === (phase !== "checking" && phase !== "arranging-map")',
  ], scanPhase),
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
