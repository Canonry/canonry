import { useEffect, useId, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  describeError,
  isRedactedNotificationUrl,
  NOTIFICATION_EVENT_DESCRIPTIONS,
  notificationEventSchema,
  type NotificationEvent,
} from '@canonry/canonry-contracts'
import {
  patchApiV1ProjectsByName,
  patchApiV1ProjectsByNameNotificationsById,
} from '@canonry/canonry-api-client'
import {
  getApiV1ProjectsByNameQueryKey,
  getApiV1ProjectsQueryKey,
} from '@canonry/canonry-api-client/react-query'

import {
  addNotification,
  heyClient,
  invokeWeb,
  isEmbed,
  isPublicDemo,
  listNotifications,
  removeNotification,
  sendTestNotification,
  type ApiNotification,
  type ApiProject,
  type ProjectSettingsPatch,
} from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { addToast } from '../../lib/toast-store.js'
import { Field, Fields, Saves, SettingRow, SettingSection, Tick, Ticks } from '../shared/SettingRows.js'

const OUTLINE_BTN_CLASS =
  'inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50'

const TEXT_DANGER_BTN_CLASS =
  'inline-flex h-10 items-center justify-center whitespace-nowrap rounded-lg px-2 text-copy-15-strong text-negative hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50'

const EVENT_GROUPS: ReadonlyArray<{
  group: string
  events: ReadonlyArray<readonly [NotificationEvent, string]>
}> = [
  {
    group: 'AI answers',
    events: [
      ['mention.gained', 'Mention gained'],
      ['mention.lost', 'Mention lost'],
      ['citation.gained', 'Citation gained'],
      ['citation.lost', 'Citation lost'],
      ['sentiment.unfavorable', 'Answer turned unfavorable'],
    ],
  },
  {
    group: 'AI checks',
    events: [
      ['run.completed', 'Finished'],
      ['run.failed', 'Failed'],
    ],
  },
  {
    group: 'Website',
    events: [
      ['site-health.issue.new', 'A page got a critical problem'],
      ['traffic.agent.discovered', 'An unknown bot showed up'],
    ],
  },
  {
    group: 'Google reviews',
    events: [
      ['review.negative', 'Bad review'],
      ['review.rating-dropped', 'Rating went down'],
    ],
  },
  {
    group: 'Insights',
    events: [
      ['insight.critical', 'Critical'],
      ['insight.high', 'High'],
    ],
  },
  {
    group: 'Data',
    events: [
      ['health.degraded', 'Something stopped updating'],
      ['health.recovered', 'It updates again'],
      ['health.urgent', 'Website down, or data out of date'],
      ['health.urgent-resolved', 'That is solved'],
    ],
  },
]

const DEFAULT_EVENTS: NotificationEvent[] = ['mention.gained', 'mention.lost', 'citation.gained', 'citation.lost']
const UNDO_DELETE_DELAY_MS = 10_000

function summarizeEventGroups(events: readonly string[]): string {
  const names = EVENT_GROUPS
    .filter(({ events: groupEvents }) => groupEvents.some(([key]) => events.includes(key)))
    .map(({ group }, index) => (index > 0 && !/^(?:AI|Google)/.test(group) ? group[0]!.toLowerCase() + group.slice(1) : group))
  return names.length > 0 ? names.join(', ') : 'No events'
}

function EventGroupTicks({
  selectedEvents,
  disabled,
  onToggle,
}: {
  selectedEvents: readonly string[]
  disabled: boolean
  onToggle: (event: NotificationEvent) => void
}) {
  return (
    <ul className="grid gap-3">
      {EVENT_GROUPS.map(({ group, events }) => (
        <li
          key={group}
          className="grid grid-cols-[140px_minmax(0,1fr)] items-baseline gap-4 border-b border-(--line-row) pb-3 last:border-b-0 max-sm:grid-cols-1 max-sm:gap-2"
        >
          <span className="text-copy-14 text-secondary">{group}</span>
          <Ticks>
            {events.map(([eventKey, label]) => (
              <span key={eventKey} title={NOTIFICATION_EVENT_DESCRIPTIONS[eventKey]}>
                <Tick
                  label={label}
                  checked={selectedEvents.includes(eventKey)}
                  disabled={disabled}
                  onChange={() => onToggle(eventKey)}
                />
              </span>
            ))}
          </Ticks>
        </li>
      ))}
    </ul>
  )
}

export interface NotificationsSectionProps {
  projectName: string
  project?: Pick<ApiProject, 'name' | 'configRevision' | 'negativeReviewMaxStars'>
  onUpdateProject?: (projectName: string, updates: ProjectSettingsPatch) => Promise<void>
  openRowId?: string | null
  onOpenRowChange?: (rowId: string | null) => void
}

export function NotificationsSection({
  projectName,
  project,
  onUpdateProject: _onUpdateProject,
  openRowId,
  onOpenRowChange,
}: NotificationsSectionProps) {
  const queryClient = useQueryClient()
  const { canWrite } = useAccount()
  const embed = isEmbed()
  const demo = isPublicDemo()
  const canManage = canWrite && !embed && !demo
  const fieldId = useId()

  const [localOpen, setLocalOpen] = useState<string | null>(null)
  const currentOpen = openRowId !== undefined ? openRowId : localOpen
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  const [notifs, setNotifs] = useState<ApiNotification[] | 'loading'>('loading')
  const [editingEvents, setEditingEvents] = useState<Record<string, string[]>>({})
  const [pendingRemovalIds, setPendingRemovalIds] = useState<Set<string>>(new Set())
  const pendingDeleteTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

  const [webhookUrl, setWebhookUrl] = useState('')
  const [newEvents, setNewEvents] = useState<NotificationEvent[]>(DEFAULT_EVENTS)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [testStates, setTestStates] = useState<Record<string, { state: 'testing' | 'ok' | 'fail'; status?: number }>>({})

  const storedStars = project?.negativeReviewMaxStars ?? 3
  const [starsDraft, setStarsDraft] = useState<string>(String(storedStars))
  useEffect(() => {
    setStarsDraft(String(storedStars))
  }, [storedStars])

  useEffect(() => {
    listNotifications(projectName).then(setNotifs).catch(() => setNotifs([]))
  }, [projectName])

  // Flush any pending webhook removals when the tab unmounts so an accepted
  // Remove still completes if the operator navigates away within 10s.
  useEffect(() => () => {
    for (const [id, timer] of pendingDeleteTimers.current.entries()) {
      clearTimeout(timer)
      void removeNotification(projectName, id).catch(() => {})
    }
    pendingDeleteTimers.current.clear()
  }, [projectName])

  const setRowOpen = (rowId: string, nextOpen: boolean, restoreFocus = false) => {
    const next = nextOpen ? rowId : null
    if (!nextOpen && restoreFocus) {
      queueMicrotask(() => buttonRefs.current[rowId]?.focus())
    }
    setError(null)
    if (openRowId === undefined) setLocalOpen(next)
    onOpenRowChange?.(next)
  }

  function scheduleWebhookRemoval(id: string) {
    if (!canManage || pendingDeleteTimers.current.has(id)) return
    setPendingRemovalIds(prev => new Set(prev).add(id))
    const timer = setTimeout(() => {
      pendingDeleteTimers.current.delete(id)
      void removeNotification(projectName, id)
        .then(() => {
          setNotifs(prev => (prev === 'loading' ? prev : prev.filter(item => item.id !== id)))
          setPendingRemovalIds(prev => {
            const next = new Set(prev)
            next.delete(id)
            return next
          })
        })
        .catch(err => {
          setPendingRemovalIds(prev => {
            const next = new Set(prev)
            next.delete(id)
            return next
          })
          setError(describeError(err))
        })
    }, UNDO_DELETE_DELAY_MS)
    pendingDeleteTimers.current.set(id, timer)
  }

  function undoWebhookRemoval(id: string) {
    const timer = pendingDeleteTimers.current.get(id)
    if (timer !== undefined) {
      clearTimeout(timer)
      pendingDeleteTimers.current.delete(id)
    }
    setPendingRemovalIds(prev => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }

  async function handleSaveWebhookEvents(notif: ApiNotification) {
    if (!canManage || saving) return
    const nextEvents = (editingEvents[notif.id] ?? notif.events).filter(
      (evt): evt is NotificationEvent => notificationEventSchema.safeParse(evt).success,
    )
    if (nextEvents.length === 0) {
      setError('Choose at least one event.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const { data } = await patchApiV1ProjectsByNameNotificationsById({
        client: heyClient,
        path: { name: projectName, id: notif.id },
        body: { events: nextEvents },
        throwOnError: true,
      })
      setNotifs(prev => (prev === 'loading' ? prev : prev.map(item => (item.id === notif.id ? data : item))))
      setRowOpen(`w-${notif.id}`, false, true)
      addToast({ title: 'Saved', detail: 'Alert events updated.', tone: 'positive' })
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSaving(false)
    }
  }

  async function handleToggleWebhookEnabled(notif: ApiNotification) {
    if (!canManage || saving) return
    setSaving(true)
    setError(null)
    try {
      const { data } = await patchApiV1ProjectsByNameNotificationsById({
        client: heyClient,
        path: { name: projectName, id: notif.id },
        body: { enabled: !notif.enabled },
        throwOnError: true,
      })
      setNotifs(prev => (prev === 'loading' ? prev : prev.map(item => (item.id === notif.id ? data : item))))
      addToast({
        title: data.enabled ? 'Alert turned on' : 'Alert paused',
        tone: 'positive',
      })
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSaving(false)
    }
  }

  async function handleTest(id: string) {
    setTestStates(prev => ({ ...prev, [id]: { state: 'testing' } }))
    try {
      const result = await sendTestNotification(projectName, id)
      setTestStates(prev => ({ ...prev, [id]: { state: result.ok ? 'ok' : 'fail', status: result.status } }))
      if (result.ok) {
        addToast({
          title: 'Test alert sent',
          detail: `Webhook returned status ${result.status}.`,
          tone: 'positive',
          dedupeKey: `notification:test:${projectName}:${id}`,
          dedupeMode: 'replace',
        })
      }
    } catch {
      setTestStates(prev => ({ ...prev, [id]: { state: 'fail' } }))
    }
  }

  async function handleAdd() {
    if (!canManage || !webhookUrl.trim() || newEvents.length === 0 || saving) return
    setSaving(true)
    setError(null)
    try {
      const result = await addNotification(projectName, {
        channel: 'webhook',
        url: webhookUrl.trim(),
        events: newEvents,
      })
      setNotifs(prev => (prev === 'loading' ? [result] : [...prev, result]))
      setWebhookUrl('')
      setNewEvents(DEFAULT_EVENTS)
      setRowOpen('w-new', false, true)
      addToast({
        title: 'Alert added',
        detail: `Alerts will be sent to ${result.urlHost}.`,
        tone: 'positive',
        dedupeKey: `notification:add:${projectName}`,
        dedupeMode: 'drop',
      })
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSaving(false)
    }
  }

  async function handleSaveBadReviewStars() {
    if (!canManage || !project || saving) return
    const nextStars = Number(starsDraft)
    if (![1, 2, 3, 4].includes(nextStars)) return
    setSaving(true)
    setError(null)
    try {
      const updated = await invokeWeb<ApiProject>(() =>
        patchApiV1ProjectsByName({
          client: heyClient,
          path: { name: project.name },
          body: {
            expectedConfigRevision: project.configRevision,
            negativeReviewMaxStars: nextStars,
          },
        }),
      )
      queryClient.setQueryData(
        getApiV1ProjectsByNameQueryKey({ client: heyClient, path: { name: project.name } }),
        updated,
      )
      queryClient.setQueryData<ApiProject[]>(
        getApiV1ProjectsQueryKey({ client: heyClient }),
        items => items?.map(item => (item.name === updated.name ? updated : item)),
      )
      setRowOpen('w-stars', false, true)
      addToast({ title: 'Saved', detail: `Bad review threshold set to ${nextStars} stars or fewer.`, tone: 'positive' })
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSaving(false)
    }
  }

  const webhookList = notifs === 'loading' ? [] : notifs

  return (
    <SettingSection id="notifications" title="Alerts">
      {notifs === 'loading' ? (
        <p role="status" className="py-4 text-copy-14 text-secondary">Loading alerts…</p>
      ) : null}

      {webhookList.map((notif, index) => {
        const rowId = `w-${notif.id}`
        const pendingRemoval = pendingRemovalIds.has(notif.id)
        const selectedForRow = editingEvents[notif.id] ?? notif.events
        const testState = testStates[notif.id]
        const redacted = isRedactedNotificationUrl(notif.url)

        return (
          <SettingRow
            key={notif.id}
            id={rowId}
            name={notif.urlHost || `Webhook ${index + 1}`}
            value={!pendingRemoval && notif.enabled ? summarizeEventGroups(notif.events) : undefined}
            quiet={pendingRemoval ? 'Removed' : !notif.enabled ? 'Paused' : undefined}
            open={currentOpen === rowId}
            onToggle={nextOpen => {
              if (nextOpen) {
                setEditingEvents(prev => ({ ...prev, [notif.id]: notif.events }))
              }
              setRowOpen(rowId, nextOpen)
            }}
            buttonRef={el => { buttonRefs.current[rowId] = el }}
          >
            {pendingRemoval ? (
              <div className="flex flex-wrap items-center gap-4">
                <p className="text-copy-14 text-secondary">Webhook removed. Undo before leaving to keep it.</p>
                <button
                  type="button"
                  onClick={() => undoWebhookRemoval(notif.id)}
                  className="text-copy-15-strong text-link hover:underline"
                >
                  Undo
                </button>
              </div>
            ) : (
              <>
                <Fields>
                  <Field
                    label="Address"
                    wide
                    htmlFor={`${fieldId}-addr-${notif.id}`}
                    help={redacted ? 'Saved. Address is hidden for security' : undefined}
                  >
                    <input
                      id={`${fieldId}-addr-${notif.id}`}
                      type="text"
                      readOnly
                      value={redacted ? '' : (notif.urlDisplay ?? notif.url)}
                      placeholder="Saved. Leave empty to keep it"
                    />
                  </Field>
                </Fields>

                <EventGroupTicks
                  selectedEvents={selectedForRow}
                  disabled={!canManage || saving}
                  onToggle={evt => {
                    setEditingEvents(prev => {
                      const current = prev[notif.id] ?? notif.events
                      const next = current.includes(evt)
                        ? current.filter(item => item !== evt)
                        : [...current, evt]
                      return { ...prev, [notif.id]: next }
                    })
                  }}
                />

                {testState ? (
                  <p role="status" className={`text-copy-14 ${testState.state === 'ok' ? 'text-positive' : testState.state === 'fail' ? 'text-negative' : 'text-secondary'}`}>
                    {testState.state === 'testing'
                      ? 'Sending test…'
                      : testState.state === 'ok'
                        ? `Test delivered${testState.status ? ` (${testState.status})` : ''}`
                        : `Test failed${testState.status ? ` (${testState.status})` : ''}`}
                  </p>
                ) : null}

                {canManage ? (
                  <Saves
                    saving={saving}
                    disabled={selectedForRow.length === 0}
                    onSave={() => void handleSaveWebhookEvents(notif)}
                    onCancel={() => {
                      setEditingEvents(prev => ({ ...prev, [notif.id]: notif.events }))
                      setRowOpen(rowId, false, true)
                    }}
                    status={error}
                    statusTone="negative"
                    extras={
                      <>
                        <button
                          type="button"
                          disabled={saving || testState?.state === 'testing'}
                          onClick={asyncHandler(() => handleTest(notif.id))}
                          className={OUTLINE_BTN_CLASS}
                        >
                          Send a test
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={asyncHandler(() => handleToggleWebhookEnabled(notif))}
                          className={OUTLINE_BTN_CLASS}
                        >
                          {notif.enabled ? 'Pause' : 'Turn on'}
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => scheduleWebhookRemoval(notif.id)}
                          className={TEXT_DANGER_BTN_CLASS}
                        >
                          Remove
                        </button>
                      </>
                    }
                  />
                ) : null}
              </>
            )}
          </SettingRow>
        )
      })}

      {project ? (
        <SettingRow
          id="w-stars"
          name="What counts as a bad review"
          value={`${storedStars} ${storedStars === 1 ? 'star' : 'stars'} or fewer`}
          open={currentOpen === 'w-stars'}
          onToggle={nextOpen => setRowOpen('w-stars', nextOpen)}
          buttonRef={el => { buttonRefs.current['w-stars'] = el }}
        >
          <Fields>
            <Field label="Stars or fewer" third htmlFor={`${fieldId}-bad-review-stars`}>
              <select
                id={`${fieldId}-bad-review-stars`}
                disabled={!canManage || saving}
                value={starsDraft}
                onChange={event => setStarsDraft(event.target.value)}
              >
                <option value="1">1</option>
                <option value="2">2</option>
                <option value="3">3</option>
                <option value="4">4</option>
              </select>
            </Field>
          </Fields>
          {canManage ? (
            <Saves
              saving={saving}
              disabled={Number(starsDraft) === storedStars}
              onSave={() => void handleSaveBadReviewStars()}
              onCancel={() => {
                setStarsDraft(String(storedStars))
                setRowOpen('w-stars', false, true)
              }}
              status={error}
              statusTone="negative"
            />
          ) : null}
        </SettingRow>
      ) : null}

      {canManage ? (
        <SettingRow
          id="w-new"
          name="Add an alert"
          open={currentOpen === 'w-new'}
          onToggle={nextOpen => setRowOpen('w-new', nextOpen)}
          buttonRef={el => { buttonRefs.current['w-new'] = el }}
        >
          <Fields>
            <Field
              label="Webhook address"
              wide
              htmlFor={`${fieldId}-new-webhook`}
              hint="https://"
              help="Slack, Discord or your own address"
            >
              <input
                id={`${fieldId}-new-webhook`}
                type="url"
                disabled={saving}
                placeholder="https://"
                value={webhookUrl}
                onChange={event => setWebhookUrl(event.target.value)}
              />
            </Field>
          </Fields>

          <EventGroupTicks
            selectedEvents={newEvents}
            disabled={saving}
            onToggle={evt => {
              setNewEvents(prev => (prev.includes(evt) ? prev.filter(item => item !== evt) : [...prev, evt]))
            }}
          />

          <Saves
            primaryLabel={saving ? 'Adding…' : 'Add'}
            saving={saving}
            disabled={!webhookUrl.trim() || newEvents.length === 0}
            onSave={() => void handleAdd()}
            onCancel={() => {
              setWebhookUrl('')
              setNewEvents(DEFAULT_EVENTS)
              setRowOpen('w-new', false, true)
            }}
            status={error}
            statusTone="negative"
          />
        </SettingRow>
      ) : null}
    </SettingSection>
  )
}
