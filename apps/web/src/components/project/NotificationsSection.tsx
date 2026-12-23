import { useEffect, useState } from 'react'
import { NOTIFICATION_EVENT_DESCRIPTIONS, notificationEventSchema, type NotificationEvent } from '@canonry/canonry-contracts'

import { Button } from '../ui/button.js'
import { Card } from '../ui/card.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { useHashAnchorScroll } from '../../hooks/use-hash-anchor-scroll.js'
import { addToast } from '../../lib/toast-store.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { listNotifications, addNotification, removeNotification, sendTestNotification, isEmbed, isPublicDemo, type ApiNotification } from '../../api.js'

// --- Notification events ---
// Every event the server accepts, in the contract's order. Keyed by the event
// type, so a new event cannot ship without a label here.
const EVENT_LABELS: Record<NotificationEvent, string> = {
  'citation.lost': 'Citation lost',
  'citation.gained': 'Citation gained',
  'mention.lost': 'Mention lost',
  'mention.gained': 'Mention gained',
  'run.completed': 'Run completed',
  'run.failed': 'Run failed',
  'insight.critical': 'Critical insight',
  'insight.high': 'High-severity insight',
  'health.degraded': 'Health degraded',
  'health.recovered': 'Health recovered',
  'health.urgent': 'Urgent health problem',
  'health.urgent-resolved': 'Urgent problem resolved',
  'review.negative': 'Negative review',
  'review.rating-dropped': 'Rating dropped',
  'traffic.agent.discovered': 'New bot or agent',
  'site-health.issue.new': 'New Agent Readiness problem',
  'sentiment.unfavorable': 'Answer turned unfavorable',
}

const NOTIFICATION_EVENTS = notificationEventSchema.options.map(value => ({
  value,
  label: EVENT_LABELS[value],
  description: NOTIFICATION_EVENT_DESCRIPTIONS[value],
}))

/** Both AI visibility signals, lost and gained: a mention and a citation move independently. */
const DEFAULT_EVENTS: NotificationEvent[] = ['mention.lost', 'mention.gained', 'citation.lost', 'citation.gained']

function eventLabel(event: string): string {
  const known = notificationEventSchema.safeParse(event)
  return known.success ? EVENT_LABELS[known.data] : event
}

export function NotificationsSection({ projectName }: { projectName: string }) {
  const [notifs, setNotifs] = useState<ApiNotification[] | 'loading'>('loading')
  const [adding, setAdding] = useState(false)
  const [webhookUrl, setWebhookUrl] = useState('')
  const [selectedEvents, setSelectedEvents] = useState<string[]>(DEFAULT_EVENTS)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [testStates, setTestStates] = useState<Record<string, { state: 'testing' | 'ok' | 'fail'; status?: number }>>({})
  const [removingIds, setRemovingIds] = useState<Set<string>>(new Set())
  // An embed and the public demo list webhooks without offering to change them.
  const canManage = !isEmbed() && !isPublicDemo()

  useEffect(() => {
    listNotifications(projectName).then(setNotifs).catch(() => setNotifs([]))
  }, [projectName])

  const toggleEvent = (evt: string) => {
    setSelectedEvents(prev => prev.includes(evt) ? prev.filter(e => e !== evt) : [...prev, evt])
  }

  const handleAdd = async () => {
    if (!webhookUrl.trim() || selectedEvents.length === 0) return
    setSaving(true)
    setError(null)
    try {
      const result = await addNotification(projectName, {
        channel: 'webhook',
        url: webhookUrl.trim(),
        events: selectedEvents,
      })
      setNotifs(prev => prev === 'loading' ? [result] : [...prev, result])
      setWebhookUrl('')
      setSelectedEvents(DEFAULT_EVENTS)
      setAdding(false)
      addToast({
        title: 'Webhook added',
        detail: `Notifications will be sent to ${result.url}.`,
        tone: 'positive',
        dedupeKey: `notification:add:${projectName}`,
        dedupeMode: 'drop',
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to add webhook')
    } finally {
      setSaving(false)
    }
  }

  const handleRemove = async (id: string) => {
    if (removingIds.has(id)) return
    setRemovingIds(prev => new Set(prev).add(id))
    try {
      await removeNotification(projectName, id)
      setNotifs(prev => prev === 'loading' ? prev : prev.filter(n => n.id !== id))
      addToast({
        title: 'Webhook removed',
        detail: `${projectName} no longer sends notifications to this endpoint.`,
        tone: 'positive',
        dedupeKey: `notification:remove:${projectName}:${id}`,
        dedupeMode: 'drop',
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to remove webhook')
    } finally {
      setRemovingIds(prev => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  }

  const handleTest = async (id: string) => {
    setTestStates(prev => ({ ...prev, [id]: { state: 'testing' } }))
    try {
      const result = await sendTestNotification(projectName, id)
      setTestStates(prev => ({ ...prev, [id]: { state: result.ok ? 'ok' : 'fail', status: result.status } }))
      if (result.ok) {
        addToast({
          title: 'Test notification sent',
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

  useHashAnchorScroll('notifications')

  return (
    <section id="notifications" className="page-section-divider scroll-mt-24">
      <div className="section-head section-head-inline">
        <div>
          <h2>Notifications</h2>
        </div>
        {canManage && notifs !== 'loading' && (
          <Button type="button" variant="outline" size="sm" onClick={() => { setAdding(!adding); setError(null) }}>
            {adding ? 'Cancel' : '+ Add webhook'}
          </Button>
        )}
      </div>

      {canManage && adding && (
        <div className="mb-3 material-base p-4 space-y-3">
          <div className="space-y-1.5">
            <label className="text-label-12-strong text-secondary">Webhook URL</label>
            <input
              className="w-full rounded border border-strong bg-transparent px-2 py-1.5 text-label-14 text-strong placeholder-mono-400 focus:border-mono-500 focus:outline-none"
              type="url"
              placeholder="https://hooks.example.com/canonry"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-label-12-strong text-secondary">Trigger on</label>
            <div className="flex flex-wrap gap-3">
              {NOTIFICATION_EVENTS.map(evt => (
                <label key={evt.value} title={evt.description} className="flex items-center gap-1.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    className="rounded border-mono-600 bg-mono-800"
                    checked={selectedEvents.includes(evt.value)}
                    onChange={() => toggleEvent(evt.value)}
                  />
                  <span className="text-label-14 text-neutral">{evt.label}</span>
                </label>
              ))}
            </div>
          </div>
          {error && <p className="text-negative-400 text-copy-14">{error}</p>}
          <div className="flex gap-2 justify-end">
            <Button type="button" variant="outline" size="sm" onClick={() => { setAdding(false); setError(null) }}>Cancel</Button>
            <Button
              type="button"
              size="sm"
              disabled={saving || !webhookUrl.trim() || selectedEvents.length === 0}
              onClick={asyncHandler(handleAdd)}
            >
              {saving ? 'Adding…' : 'Add webhook'}
            </Button>
          </div>
        </div>
      )}

      {notifs === 'loading' && <p className="supporting-copy">Loading…</p>}

      {notifs !== 'loading' && notifs.length === 0 && !adding && (
        <Card className="surface-card compact-card">
          <p className="supporting-copy">No webhooks configured. Add one to get alerted when mentions or citations change or runs complete.</p>
        </Card>
      )}

      {notifs !== 'loading' && notifs.length > 0 && (
        <div className="evidence-table-wrap">
          <table className="evidence-table">
            <thead>
              <tr>
                <th>Endpoint</th>
                <th>Events</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {notifs.map(n => (
                <tr key={n.id}>
                  <td className="evidence-query-cell">
                    <span className="text-label-12-mono text-neutral break-all" title={n.urlHost}>
                      {n.urlDisplay ?? n.url}
                    </span>
                  </td>
                  <td>
                    <div className="flex flex-wrap gap-1">
                      {n.events.map(evt => (
                        <span key={evt} title={evt} className="inline-flex items-center rounded-full border border-strong bg-surface-inset px-2 py-0.5 text-label-12-strong text-secondary normal-case">
                          {eventLabel(evt)}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td>
                    <ToneBadge tone={n.enabled ? 'positive' : 'neutral'}>
                      {n.enabled ? 'Active' : 'Paused'}
                    </ToneBadge>
                  </td>
                  <td>
                    <div className="flex items-center gap-1 justify-end">
                      {testStates[n.id] && (() => {
                        const t = testStates[n.id]
                        const label = t.state === 'testing' ? 'Sending\u2026'
                          : t.state === 'ok' ? `Delivered${t.status ? ` (${t.status})` : ''}`
                          : `Failed${t.status ? ` (${t.status})` : ''}`
                        return (
                          <ToneBadge tone={t.state === 'ok' ? 'positive' : t.state === 'fail' ? 'negative' : 'neutral'}>
                            {label}
                          </ToneBadge>
                        )
                      })()}
                      {canManage && (
                        <Button variant="ghost" size="sm" type="button" disabled={testStates[n.id]?.state === 'testing'} onClick={() => { void handleTest(n.id) }}>
                          Test
                        </Button>
                      )}
                      {canManage && (
                        <Button variant="ghost" size="sm" type="button" disabled={removingIds.has(n.id)} onClick={() => { void handleRemove(n.id) }}>
                          {removingIds.has(n.id) ? 'Removing…' : 'Remove'}
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {error && <p className="text-negative-400 text-copy-14 mt-2">{error}</p>}
        </div>
      )}
    </section>
  )
}
