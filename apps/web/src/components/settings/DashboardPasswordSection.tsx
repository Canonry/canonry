import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { fetchSession, setupDashboardPassword } from '../../api.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { addToast } from '../../lib/toast-store.js'
import { Button } from '../ui/button.js'

const SESSION_QUERY_KEY = ['settings', 'dashboard-session'] as const

/** Sets the dashboard password on an install that opens without one. Shows nothing once there is a password. */
export function DashboardPasswordSection() {
  const queryClient = useQueryClient()
  const session = useQuery({ queryKey: SESSION_QUERY_KEY, queryFn: fetchSession, staleTime: 0, retry: false })
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!session.data?.localAccess) return null

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (password.trim().length < 8) {
      setError('Use at least 8 characters.')
      return
    }
    if (password !== confirmation) {
      setError('Passwords do not match.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await setupDashboardPassword(password.trim())
      addToast({ title: 'Password set', detail: 'Other browsers now need it to open this dashboard.', tone: 'positive' })
      await queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The password was not saved.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section aria-labelledby="dashboard-password-title" className="border-t border-default pt-6">
      <div className="section-head">
        <h2 id="dashboard-password-title" className="text-heading-16 text-heading">Dashboard password</h2>
      </div>
      <p className="max-w-prose text-copy-14 text-secondary">
        No password is set, so anyone using this computer can open the dashboard. Set one before you share access to it.
      </p>
      <form className="mt-4 flex max-w-2xl flex-wrap items-end gap-3" onSubmit={asyncHandler(save)}>
        <label className="grow basis-52 space-y-1.5 text-label-14 text-heading">
          <span className="block">New password</span>
          <input className="setup-input w-full" type="password" autoComplete="new-password" required value={password}
            aria-describedby={error ? 'dashboard-password-error' : undefined}
            onChange={event => { setPassword(event.target.value); setError(null) }} />
        </label>
        <label className="grow basis-52 space-y-1.5 text-label-14 text-heading">
          <span className="block">Confirm password</span>
          <input className="setup-input w-full" type="password" autoComplete="new-password" required value={confirmation}
            aria-describedby={error ? 'dashboard-password-error' : undefined}
            onChange={event => { setConfirmation(event.target.value); setError(null) }} />
        </label>
        <Button type="submit" variant="secondary" disabled={saving || !password || !confirmation}>{saving ? 'Saving…' : 'Set password'}</Button>
      </form>
      {error ? <p id="dashboard-password-error" role="alert" className="mt-2 text-copy-14 text-negative-400">{error}</p> : null}
    </section>
  )
}
