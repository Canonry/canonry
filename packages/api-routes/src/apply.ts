import { equalIgnoringCase, internalError, ProviderWorkflows } from '@canonry/canonry-contracts'
import crypto from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { projects, schedules, notifications, readNegativeReviewMaxStars, writeNegativeReviewMaxStars } from '@canonry/canonry-db'
import { competitorAliasProjectIdentity, DEFAULT_COMPETITOR_AUTO_ALIAS_MODE, diffProjectConfigState, forbidden, isRedactedNotificationUrl, isValidTimezone, nextScheduleUpdatedAt, normalizeProjectAliases, scheduleEnabledAt, projectConfigSchema, resolveConfigSpecQueries, resolveProjectQualifiedAliases, requireSiteAuditDomains, resolveSiteAuditDomains, SchedulableRunKinds, validationError, describeError, type ApplyPreviewDto } from '@canonry/canonry-contracts'
import { competitorSetChangeAuditFields, competitorAliasAuditFields, competitorIdentityChanged, competitorNames, competitorWritesFromEntries, planCompetitorSet, readStoredCompetitors, syncCompetitorSet } from './competitor-writes.js'
import type { ProviderAdapterInfo } from './settings.js'
import { assertProviderRouteScope, invalidProviderSelections, providerRouteFamilies, pruneProviderDispatchModes, pruneProviderModelsForProviders, validateProviderDispatchModes, validateProviderModels } from './provider-models.js'
import { requireInstanceAdministrator, requireProjectCreation } from './auth.js'
import { assertWebsiteSelection, retainedGscSitemap, type GoogleConnectionStore } from './google.js'
import { assertSearchSiteCanChange, changeSearchSite, moveSearchHistoryToDomain, type SearchSiteLookup } from './search-site-change.js'
import { writeAuditLog } from './helpers.js'
import { readMarketCompetitorPins } from './plan-competitors.js'
import { marketNameChanges, readMarketCompetitorNames } from './market-competitor-names.js'
import { assertProviderModelScope, requireQualifiedAliases } from './projects.js'
import { assertQueryReplacementAllowed, replaceProjectQueries } from './query-replace.js'
import { activeRevisionProviders } from './run-queue.js'
import { assertScheduleCron, nextRunFromSchedule, resolvePreset } from './schedule-utils.js'
import { resolveWebhookTarget } from './webhooks.js'
import { notificationAuditDiff, planNotificationSet, syncNotificationSet, type NotificationSetPlan } from './notification-writes.js'
import { readProjectConfigState } from './project-config-state.js'
import { assertTopicsSupported, syncConfigTopics } from './query-topics.js'

class ApplyPreviewRollback extends Error {
  constructor(readonly preview: ApplyPreviewDto) {
    super('Apply preview rollback')
    this.name = 'ApplyPreviewRollback'
  }
}

export interface ApplyRoutesOptions {
  onScheduleUpdated?: (action: 'upsert' | 'delete', projectId: string, kind: import('@canonry/canonry-contracts').SchedulableRunKind) => void
  onProjectUpserted?: (projectId: string, projectName: string) => void
  /** Post-commit lifecycle hook; failures must not turn a committed create into an HTTP 500. */
  onProjectCreated?: (projectId: string, projectName: string) => void
  /** See `ProjectRoutesOptions.onAliasesChanged`. */
  onAliasesChanged?: (projectId: string, projectName: string) => void
  /** See `CompetitorRoutesOptions.onCompetitorAliasesChanged`. */
  onCompetitorAliasesChanged?: (projectId: string, projectName: string) => void
  /** See `CompetitorRoutesOptions.onCompetitorAutoAliasRescan`; fired when apply adds a competitor. */
  onCompetitorAutoAliasRescan?: (projectId: string, projectName: string) => void
  googleConnectionStore?: GoogleConnectionStore
  /** Lets a project's search history follow a change of `canonicalDomain`. */
  selectedSearchSite?: SearchSiteLookup
  /** Full descriptors from registered adapters — used to reject unknown providers and invalid model overrides. */
  providerAdapters?: ProviderAdapterInfo[]
  /** Allow webhook URLs that resolve to loopback addresses. Defaults to false. */
  allowLoopbackWebhooks?: boolean
}

export async function applyRoutes(app: FastifyInstance, opts?: ApplyRoutesOptions) {
  const routeFamilies = providerRouteFamilies(opts?.providerAdapters)
  const allowLoopback = opts?.allowLoopbackWebhooks === true
  const notifyProjectCreated = (projectId: string, projectName: string): void => {
    try {
      opts?.onProjectCreated?.(projectId, projectName)
    } catch (error) {
      app.log.error({ error, projectId, projectName }, 'Project-created callback failed after commit')
    }
  }
  const executeApply = async (request: FastifyRequest, reply: FastifyReply, mode: 'commit' | 'preview') => {
    const parsed = projectConfigSchema.safeParse(request.body)
    if (!parsed.success) {
      throw validationError('Invalid project config', {
        issues: parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })),
      })
    }

    const config = parsed.data

    // Validate provider names against registered adapters
    const validNames = opts?.providerAdapters?.map(adapter => adapter.name) ?? []
    if (validNames.length) {
      const allProviders = [
        ...(config.spec.providers ?? []),
        ...(config.spec.schedule?.providers ?? []),
      ]
      if (allProviders.length) {
        const invalid = invalidProviderSelections(allProviders, validNames, opts?.providerAdapters, ProviderWorkflows['visibility-sweep'])
        if (invalid.length) {
          throw validationError(`Invalid provider(s): ${[...new Set(invalid)].join(', ')}. Must be one of: ${validNames.join(', ')}`, {
            invalidProviders: [...new Set(invalid)],
            validProviders: validNames,
          })
        }
      }
    }
    const specProviders = config.spec.providers ?? []
    const providerModels = pruneProviderModelsForProviders(
      validateProviderModels(config.spec.providerModels ?? {}, opts?.providerAdapters),
      specProviders,
    )
    // Present = declarative, absent = untouched (like `queries`): a converge
    // that does not manage dispatch never clears a preference set elsewhere.
    const specDispatchModes = config.spec.providerDispatchModes === undefined
      ? undefined
      : validateProviderDispatchModes(config.spec.providerDispatchModes, opts?.providerAdapters)
    // The spec's competitor set: a bare domain keeps that competitor's curated
    // aliases, `{ domain, aliases }` sets them exactly. It is planned against
    // the stored rows after the scope check (a stated alias that breaks the
    // shared rules fails the apply before any write) and redone inside the
    // transaction. Aliases the spec's own identity claims cannot be competitors'.
    const specAliasIdentity = competitorAliasProjectIdentity({
      displayName: config.spec.displayName,
      aliases: normalizeProjectAliases(config.spec.displayName, config.spec.aliases),
      canonicalDomain: config.spec.canonicalDomain,
      ownedDomains: config.spec.ownedDomains,
    })
    const competitorWrites = competitorWritesFromEntries(config.spec.competitors)

    // Cron syntax depends on whether the transaction retains a paused expression.
    let resolvedSchedule: { cronExpr: string; preset: string | null; recurrence: import('@canonry/canonry-contracts').CalendarRecurrence | null; timezone: string } | null = null
    let deleteSchedule = false
    if (config.spec.schedule) {
      const schedSpec = config.spec.schedule
      let cronExpr = ''
      let preset: string | null = null
      const recurrence = schedSpec.recurrence ?? null

      if (schedSpec.preset) {
        preset = schedSpec.preset
        try {
          cronExpr = resolvePreset(schedSpec.preset)
        } catch (err: unknown) {
          const msg = describeError(err)
          throw validationError(msg)
        }
      } else if (schedSpec.cron) {
        cronExpr = schedSpec.cron
      }

      const timezone = schedSpec.timezone ?? 'UTC'
      if (!isValidTimezone(timezone)) throw validationError(`Invalid timezone: ${timezone}`)
      resolvedSchedule = { cronExpr, preset, recurrence, timezone }
    } else {
      deleteSchedule = true
    }

    const name = config.metadata.name
    const gscWebsite = config.spec.google?.gsc?.propertyUrl
    // Whether this caller may apply the spec turns only on the caller and the
    // project stored under its name, so it is decided before the webhook
    // lookups below: a caller these gates refuse never makes the server
    // resolve a host. It is decided again after them, because their await
    // lets another request delete or create the project in the meantime, and
    // the writes follow that second answer.
    const authorizeApply = () => {
      const stored = app.db
        .select({ id: projects.id, providerModels: projects.providerModels, providers: projects.providers })
        .from(projects)
        .where(eq(projects.name, name))
        .get()
      // A project-scoped key may only apply to ITS OWN project — never create a
      // new project or overwrite a sibling. The target must already exist and
      // resolve to the key's project (this global route is not under the
      // /projects/:name auth gate).
      const scopedProjectId = request.apiKey?.projectId
      if (scopedProjectId && (!stored || stored.id !== scopedProjectId)) {
        throw forbidden('This API key is scoped to a single project and cannot apply this config.')
      }
      // A spec for a project that does not exist creates it, preview included:
      // the same gate as POST /projects.
      if (!stored) requireProjectCreation(request)
      if (gscWebsite !== undefined) {
        requireInstanceAdministrator(request)
        assertWebsiteSelection('gsc', gscWebsite)
      }
      // Same instance-level gate as PUT /projects/:name — apply may not be a
      // back door into choosing the execution model.
      assertProviderModelScope(request, stored?.providerModels ?? {}, providerModels, specProviders)
      assertProviderRouteScope(request, [...specProviders, ...(config.spec.schedule?.providers ?? [])], stored?.providers ?? [], routeFamilies)
      return stored
    }
    authorizeApply()

    // Validate webhook URLs before entering transaction (async I/O)
    const rawSpec = (request.body as { spec?: Record<string, unknown> })?.spec ?? {}
    const hasNotifications = 'notifications' in rawSpec
    if (hasNotifications) {
      for (const notif of config.spec.notifications) {
        if (isRedactedNotificationUrl(notif.url)) continue
        const urlCheck = await resolveWebhookTarget(notif.url ?? '', { allowLoopback })
        if (!urlCheck.ok) throw validationError(`Notification URL invalid: ${urlCheck.message}`)
      }
    }

    const now = new Date().toISOString()
    // Absent means "this apply is not managing the basket"; an explicit empty
    // list stays a deliberate clear. Resolving absent to [] made every
    // metadata-only converge (a control plane re-applying provider policy on
    // boot) delete the project's whole tracked set, once mid-sweep: the
    // in-flight snapshot inserts died on the queries FK (live 2026-08-29).
    // Same presence-check pattern as `notifications` above.
    const managesQueries = 'queries' in rawSpec || 'keywords' in rawSpec
    const configQueries = resolveConfigSpecQueries(config.spec)
    // Present = declarative over the tracked queries; absent leaves topics alone.
    const specTopics = config.spec.topics
    const managesTopics = specTopics !== undefined

    // No await from here to the transaction, so this answer holds for its writes.
    const target = authorizeApply()

    let notificationPlan: NotificationSetPlan | undefined
    if (hasNotifications) {
      const storedNotifications = target
        ? app.db.select().from(notifications).where(eq(notifications.projectId, target.id)).all()
        : []
      notificationPlan = planNotificationSet(storedNotifications, config.spec.notifications)
    }

    // Planned only after the project-scope check, so a rejection naming another
    // competitor can never describe a project this key may not read. Planned
    // against the market pins too, so the preview's names match the
    // transaction's (`syncCompetitorSet` reads them there).
    const competitorPreview = planCompetitorSet(
      target ? readStoredCompetitors(app.db, target.id) : [],
      competitorWrites,
      { replace: true, project: specAliasIdentity, marketPins: target ? readMarketCompetitorPins(app.db, target.id) : [] },
    )
    // Present = the exact list, validated against the spec's own competitors
    // (domain labels plus curated aliases) because apply replaces that set.
    // Absent keeps the stored list (below).
    const specCompetitorNames = competitorNames(competitorPreview.final)
    const specQualifiedAliases = config.spec.qualifiedAliases === undefined
      ? undefined
      : requireQualifiedAliases(
          {
            displayName: config.spec.displayName,
            aliases: normalizeProjectAliases(config.spec.displayName, config.spec.aliases),
          },
          config.spec.qualifiedAliases,
          specCompetitorNames,
        )

    // Present = the exact list, which must be the spec's own owned domains;
    // absent keeps the stored list, minus domains the spec no longer owns.
    const siteAuditDomainOwner = { canonicalDomain: config.spec.canonicalDomain, ownedDomains: config.spec.ownedDomains ?? [] }
    const specSiteAuditDomains = config.spec.siteAuditDomains === undefined
      ? undefined
      : requireSiteAuditDomains(siteAuditDomainOwner, config.spec.siteAuditDomains, 'siteAuditDomains')

    const gscStore = gscWebsite ? opts?.googleConnectionStore : undefined
    const domain = config.spec.canonicalDomain
    const gscConnection = gscStore?.getConnection(domain, 'gsc')
    const gscChange = gscWebsite && gscConnection && gscConnection.propertyId !== gscWebsite
      ? {
          from: { propertyId: gscConnection.propertyId, sitemapUrl: gscConnection.sitemapUrl },
          to: { propertyId: gscWebsite, sitemapUrl: retainedGscSitemap(gscConnection, gscWebsite) },
        }
      : null

    // All validation done — wrap all SQLite writes in a single transaction.
    let projectId: string
    const lifecycle = { projectCreated: false, competitorAliasesChanged: false, competitorsAdded: false }
    let scheduleAction: 'upsert' | 'delete' | null = null
    let aliasesChanged = false
    let droppedAliases: ApplyPreviewDto['competitors']['droppedAliases'] = []

    try {
      app.db.transaction((tx) => {
      const beforeState = mode === 'preview' ? readProjectConfigState(tx, name, {
        managed: { queries: managesQueries, competitors: true, topics: managesTopics, schedule: true, notifications: hasNotifications },
      }) : null
      // Upsert project
      const existing = tx.select().from(projects).where(eq(projects.name, name)).get()
      // The spec's identity and competitor set can claim, or release, a name
      // learned for a competitor only a market pins without changing a stored
      // name: compare the names readers layer onto it before and after.
      const marketNamesBefore = existing ? readMarketCompetitorNames(tx, existing.id) : new Map<string, string[]>()

      const nextAliases = normalizeProjectAliases(config.spec.displayName, config.spec.aliases ?? [])
      // Only fire on actual changes to an existing project — a brand-new project
      // has no historical snapshots to backfill.
      if (existing) {
        const prevAliases = existing.aliases
        aliasesChanged = !equalIgnoringCase(prevAliases, nextAliases)
      }

      if (existing) {
        projectId = existing.id
        // Omitted keeps the stored list, minus names that no longer pass the
        // write rules against this spec's aliases and competitors.
        const qualifiedAliases = specQualifiedAliases ?? resolveProjectQualifiedAliases(
          { displayName: config.spec.displayName, aliases: nextAliases },
          existing.qualifiedAliases,
          specCompetitorNames,
        ).value
        const providerDispatchModes = pruneProviderDispatchModes(
          specDispatchModes ?? existing.providerDispatchModes,
          specProviders,
          activeRevisionProviders(tx, existing.id),
        )
        const ownedUrlPrefixes = config.spec.ownedUrlPrefixes ?? existing.ownedUrlPrefixes
        tx.update(projects).set({
          displayName: config.spec.displayName,
          canonicalDomain: config.spec.canonicalDomain,
          ownedDomains: config.spec.ownedDomains ?? [],
          ownedUrlPrefixes,
          aliases: nextAliases,
          qualifiedAliases,
          country: config.spec.country,
          language: config.spec.language,
          labels: config.metadata.labels,
          providers: config.spec.providers ?? [],
          providerModels,
          providerDispatchModes,
          measurement: config.spec.measurement,
          locations: config.spec.locations ?? [],
          defaultLocation: config.spec.defaultLocation ?? null,
          autoExtractBacklinks: config.spec.autoExtractBacklinks ?? false,
          // Present sets (null = full site); absent leaves the stored budget alone.
          ...(config.spec.siteAuditMaxPages !== undefined ? { siteAuditMaxPages: config.spec.siteAuditMaxPages } : {}),
          siteAuditDomains: specSiteAuditDomains ?? resolveSiteAuditDomains(siteAuditDomainOwner, existing.siteAuditDomains).domains,
          // Present sets; absent leaves the stored detection mode alone.
          ...(config.spec.competitorAutoAliases !== undefined ? { competitorAutoAliases: config.spec.competitorAutoAliases } : {}),
          configSource: 'config-file',
          configRevision: existing.configRevision + 1,
          updatedAt: now,
        }).where(eq(projects.id, existing.id)).run()
        moveSearchHistoryToDomain(tx, existing.id, existing.canonicalDomain, domain, opts?.selectedSearchSite, mode)

        const diff = {
          ...(!equalIgnoringCase(existing.ownedUrlPrefixes, ownedUrlPrefixes)
            ? { ownedUrlPrefixes: { before: existing.ownedUrlPrefixes, after: ownedUrlPrefixes } }
            : {}),
          ...(config.spec.competitorAutoAliases !== undefined && config.spec.competitorAutoAliases !== existing.competitorAutoAliases
            ? { competitorAutoAliases: { before: existing.competitorAutoAliases, after: config.spec.competitorAutoAliases } }
            : {}),
        }
        writeAuditLog(tx, {
          projectId,
          actor: 'api',
          action: 'project.applied',
          entityType: 'project',
          entityId: projectId,
          ...(Object.keys(diff).length ? { diff } : {}),
        })
      } else {
        projectId = crypto.randomUUID()
        lifecycle.projectCreated = true
        tx.insert(projects).values({
          id: projectId,
          name,
          displayName: config.spec.displayName,
          canonicalDomain: config.spec.canonicalDomain,
          ownedDomains: config.spec.ownedDomains ?? [],
          ownedUrlPrefixes: config.spec.ownedUrlPrefixes ?? [],
          aliases: nextAliases,
          qualifiedAliases: specQualifiedAliases ?? [],
          country: config.spec.country,
          language: config.spec.language,
          tags: [],
          labels: config.metadata.labels,
          providers: config.spec.providers ?? [],
          providerModels,
          providerDispatchModes: pruneProviderModelsForProviders(specDispatchModes ?? {}, specProviders),
          measurement: config.spec.measurement,
          locations: config.spec.locations ?? [],
          defaultLocation: config.spec.defaultLocation ?? null,
          autoExtractBacklinks: config.spec.autoExtractBacklinks ?? false,
          siteAuditMaxPages: config.spec.siteAuditMaxPages ?? null,
          siteAuditDomains: specSiteAuditDomains ?? [],
          competitorAutoAliases: config.spec.competitorAutoAliases ?? DEFAULT_COMPETITOR_AUTO_ALIAS_MODE,
          configSource: 'config-file',
          configRevision: 1,
          createdAt: now,
          updatedAt: now,
        }).run()

        writeAuditLog(tx, {
          projectId,
          actor: 'api',
          action: 'project.created',
          entityType: 'project',
          entityId: projectId,
        })
      }

      // Declarative like the project fields above: an omitted threshold means
      // the default, so applying a spec without it clears an earlier override.
      writeNegativeReviewMaxStars(tx, projectId, config.spec.negativeReviewMaxStars ?? null, now)

      // Replace queries + competitors. Query rows are the FK anchor for every
      // historical snapshot, so unchanged texts must keep their EXISTING rows —
      // delete-all + reinsert would orphan the project's whole sweep history.
      // Skipped entirely when the spec carries no queries/keywords key: absent
      // is not empty, and the audit row is skipped with it so the log never
      // claims a replacement that did not happen.
      if (managesQueries) {
        assertQueryReplacementAllowed(tx, { projectId, projectName: name }, configQueries)
        replaceProjectQueries(tx, projectId, configQueries, now)

        writeAuditLog(tx, {
          projectId,
          actor: 'api',
          action: 'queries.replaced',
          entityType: 'query',
          diff: { queries: configQueries },
        })
      }

      // Topics converge after the queries they reference are in place. They
      // never delete or re-create a query row: membership is keyed by text.
      if (specTopics !== undefined) {
        const topicProject = { id: projectId, name }
        assertTopicsSupported(tx, topicProject)
        const topicSync = syncConfigTopics(tx, topicProject, specTopics, now)
        writeAuditLog(tx, {
          projectId,
          actor: 'api',
          action: 'query-topics.replaced',
          entityType: 'query-topic',
          diff: {
            topics: specTopics.map(topic => topic.name),
            added: topicSync.added,
            removed: topicSync.removed,
            queriesMoved: topicSync.assignments.length,
            assignments: topicSync.assignments,
          },
        })
      }

      // Domains that stay keep their row (id, provenance, curated aliases);
      // removed domains are deleted and new ones inserted.
      const competitorPlan = syncCompetitorSet(tx, projectId, competitorWrites, {
        replace: true,
        project: specAliasIdentity,
        now,
      })
      droppedAliases = competitorPlan.droppedAliases
      const marketNamesChanged = existing ? marketNameChanges(marketNamesBefore, readMarketCompetitorNames(tx, projectId)) : []
      lifecycle.competitorAliasesChanged = !lifecycle.projectCreated
        && (competitorIdentityChanged(competitorPlan) || marketNamesChanged.length > 0)
      lifecycle.competitorsAdded = !lifecycle.projectCreated && competitorPlan.added.length > 0

      writeAuditLog(tx, {
        projectId,
        actor: 'api',
        action: 'competitors.replaced',
        entityType: 'competitor',
        diff: {
          competitors: competitorWrites.map(write => write.domain),
          ...competitorSetChangeAuditFields(competitorPlan),
          ...competitorAliasAuditFields(competitorPlan),
          ...(marketNamesChanged.length ? { marketNameChanges: marketNamesChanged } : {}),
        },
      })

      // Handle schedule. `canonry apply` only manages the answer-visibility
      // schedule — traffic-sync schedules have no surface in the YAML config-
      // as-code spec, so every schedules query in this block must be scoped
      // to kind='answer-visibility' or it will silently destroy / corrupt
      // the user's traffic-sync schedule on the same project.
      const AV_KIND = SchedulableRunKinds['answer-visibility']
      if (resolvedSchedule) {
        const existingSched = tx
          .select()
          .from(schedules)
          .where(and(eq(schedules.projectId, projectId), eq(schedules.kind, AV_KIND)))
          .get()
        // `enabled` is only written when the spec says so. Omitting it leaves a
        // paused schedule paused: someone disabled it from the dashboard or the
        // API for a reason, and an apply that touches the cron expression is not
        // a request to resume the sweeps. A schedule this apply creates has no
        // prior state to preserve, so it defaults to enabled.
        const specEnabled = config.spec.schedule?.enabled
        // An omitted enabled value preserves a pause already set outside config-as-code.
        const effectiveEnabled = specEnabled ?? existingSched?.enabled ?? true
        // Like the schedule route: a paused schedule may keep a cron the
        // scheduler cannot run, and an enabled one must have a cron it can.
        if (!resolvedSchedule.recurrence) assertScheduleCron(resolvedSchedule.cronExpr, resolvedSchedule.timezone, effectiveEnabled, existingSched?.cronExpr)
        const nextRunAt = effectiveEnabled
          ? nextRunFromSchedule(resolvedSchedule)
          : null
        if (effectiveEnabled && resolvedSchedule.recurrence && !nextRunAt) {
          throw validationError('Calendar recurrence has no valid future occurrence')
        }
        if (existingSched) {
          tx.update(schedules).set({
            cronExpr: resolvedSchedule.cronExpr,
            preset: resolvedSchedule.preset,
            recurrence: resolvedSchedule.recurrence,
            timezone: resolvedSchedule.timezone,
            nextRunAt,
            providers: config.spec.schedule?.providers ?? [],
            ...(specEnabled === undefined ? {} : { enabled: specEnabled, enabledAt: scheduleEnabledAt(existingSched, specEnabled, now) }),
            updatedAt: nextScheduleUpdatedAt(existingSched.updatedAt, Date.parse(now)),
          }).where(eq(schedules.id, existingSched.id)).run()
        } else {
          tx.insert(schedules).values({
            id: crypto.randomUUID(),
            projectId,
            kind: AV_KIND,
            cronExpr: resolvedSchedule.cronExpr,
            preset: resolvedSchedule.preset,
            recurrence: resolvedSchedule.recurrence,
            timezone: resolvedSchedule.timezone,
            nextRunAt,
            enabled: specEnabled ?? true,
            enabledAt: scheduleEnabledAt(undefined, specEnabled ?? true, now),
            providers: config.spec.schedule?.providers ?? [],
            createdAt: now,
            updatedAt: now,
          }).run()
        }
        scheduleAction = 'upsert'
      } else if (deleteSchedule) {
        const existingSched = tx
          .select()
          .from(schedules)
          .where(and(eq(schedules.projectId, projectId), eq(schedules.kind, AV_KIND)))
          .get()
        if (existingSched) {
          tx.delete(schedules)
            .where(and(eq(schedules.projectId, projectId), eq(schedules.kind, AV_KIND)))
            .run()
          scheduleAction = 'delete'
        }
      }

      // Handle notifications
      if (hasNotifications) {
        const notificationSync = syncNotificationSet(tx, projectId, notificationPlan!, now)

        writeAuditLog(tx, {
          projectId,
          actor: 'api',
          action: 'notifications.replaced',
          entityType: 'notification',
          diff: { notifications: notificationAuditDiff(notificationPlan!, notificationSync) },
        })
      }

      // The history moves below, together with the website save. Refuse here, while nothing is committed.
      if (gscChange) assertSearchSiteCanChange(tx, 'google', domain, gscChange.from.propertyId, gscChange.to.propertyId)

      if (mode === 'preview') {
        const afterState = readProjectConfigState(tx, name, {
          managed: {
            queries: managesQueries,
            competitors: true,
            topics: managesTopics,
            schedule: true,
            notifications: hasNotifications,
          },
        })
        if (!afterState) throw new Error('Applied project state was not readable inside the transaction')
        const effects: ApplyPreviewDto['effects'] = []
        if (aliasesChanged) effects.push('mention-backfill')
        else if (lifecycle.competitorAliasesChanged) effects.push('competitor-rescore')
        if (lifecycle.competitorsAdded) effects.push('competitor-auto-alias-rescan')
        if (scheduleAction) effects.push('schedule-reload')
        if (gscChange) effects.push('gsc-property-update')
        const preview = diffProjectConfigState(beforeState, afterState, { droppedAliases, effects })
        throw new ApplyPreviewRollback(preview)
      }
      }, { behavior: 'immediate' })
    } catch (error) {
      if (error instanceof ApplyPreviewRollback) return reply.status(200).send(error.preview)
      throw error
    }

    // The project is committed. Now its history moves and the website is saved, or
    // neither. Nothing here yields to other requests, so no sync can start between.
    let gscSaveError: ReturnType<typeof internalError> | undefined
    if (gscStore && gscChange) {
      const { from, to } = gscChange
      const save = (website: typeof from) => gscStore.updateConnection(domain, 'gsc', { ...website, updatedAt: now })
      try {
        changeSearchSite(app.db, 'google', domain, from.propertyId, to.propertyId, () => {
          if (!save(to)) throw new Error('The Google connection disappeared before saving the website.')
        })
      } catch (error) {
        request.log.error({ err: error }, 'Failed to save the Search Console website after project apply')
        let nextStep = 'Restore config writes and retry apply.'
        // No history moved, so a website saved just before the commit failed goes back too.
        try {
          if (gscStore.getConnection(domain, 'gsc')?.propertyId === to.propertyId) save(from)
        } catch (putBackError) {
          // The new website stays selected over the old one's history, and a retry sees no change to make.
          nextStep = `Its history did not move, but the config names the new website. Set propertyId for ${domain} back to ${from.propertyId}, restart Canonry and retry apply.`
          request.log.error({ err: putBackError }, nextStep)
        }
        gscSaveError = internalError(
          `Project settings were applied, but Canonry could not save the Search Console website. ${nextStep}`,
          { reason: 'gsc-property-save-failed', projectApplied: true },
        )
      }
    }

    // Notify listeners of the committed project changes even if saving the website failed.
    if (lifecycle.projectCreated) {
      notifyProjectCreated(projectId!, config.metadata.name)
    }
    if (scheduleAction) {
      opts?.onScheduleUpdated?.(scheduleAction, projectId!, SchedulableRunKinds['answer-visibility'])
    }
    if (!hasNotifications) {
      opts?.onProjectUpserted?.(projectId!, config.metadata.name)
    }
    if (aliasesChanged) {
      opts?.onAliasesChanged?.(projectId!, config.metadata.name)
    } else if (lifecycle.competitorAliasesChanged) {
      opts?.onCompetitorAliasesChanged?.(projectId!, config.metadata.name)
    }
    if (lifecycle.competitorsAdded) {
      opts?.onCompetitorAutoAliasRescan?.(projectId!, config.metadata.name)
    }
    if (gscSaveError) throw gscSaveError

    const project = app.db.select().from(projects).where(eq(projects.id, projectId!)).get()!
    return reply.status(200).send({
      id: project.id,
      name: project.name,
      displayName: project.displayName,
      canonicalDomain: project.canonicalDomain,
      ownedDomains: project.ownedDomains,
      ownedUrlPrefixes: project.ownedUrlPrefixes,
      aliases: project.aliases,
      qualifiedAliases: project.qualifiedAliases,
      country: project.country,
      language: project.language,
      tags: project.tags,
      labels: project.labels,
      providers: project.providers,
      providerModels: project.providerModels,
      providerDispatchModes: project.providerDispatchModes,
      measurement: project.measurement,
      locations: project.locations,
      defaultLocation: project.defaultLocation,
      autoExtractBacklinks: project.autoExtractBacklinks,
      negativeReviewMaxStars: readNegativeReviewMaxStars(app.db, project.id),
      siteAuditMaxPages: project.siteAuditMaxPages ?? null,
      siteAuditDomains: project.siteAuditDomains,
      competitorAutoAliases: project.competitorAutoAliases,
      configSource: project.configSource,
      configRevision: project.configRevision,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
    })
  }

  app.post('/apply', (request, reply) => executeApply(request, reply, 'commit'))
  app.post('/apply/preview', (request, reply) => executeApply(request, reply, 'preview'))
}
