import { useState, type FormEvent, type Ref } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { fetchSession, setupDashboardPassword } from '../../api.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { addToast } from '../../lib/toast-store.js'
import { Field, Fields, Saves, SettingRow } from '../shared/SettingRows.js'

const SESSION_QUERY_KEY = ['settings', 'dashboard-session'] as const

/** Sets the dashboard password on an install that opens without one. Shows nothing once there is a password. */
export function DashboardPasswordRow({ open, onToggle, buttonRef }: {
  open?: boolean
  onToggle?: (nextOpen: boolean) => void
  buttonRef?: Ref<HTMLButtonElement>
}) {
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
    <SettingRow id="y-password" name="Dashboard password" value="Not set" quiet="Anyone using this computer can open the dashboard" open={open} onToggle={onToggle} buttonRef={buttonRef}>
      <form className="grid gap-6" onSubmit={asyncHandler(save)}>
        <Fields>
          <Field label="New password">
            <input type="password" autoComplete="new-password" required value={password}
              aria-describedby={error ? 'dashboard-password-error' : undefined}
              onChange={event => { setPassword(event.target.value); setError(null) }} />
          </Field>
          <Field label="Confirm password">
            <input type="password" autoComplete="new-password" required value={confirmation}
              aria-describedby={error ? 'dashboard-password-error' : undefined}
              onChange={event => { setConfirmation(event.target.value); setError(null) }} />
          </Field>
        </Fields>
        {error ? <p id="dashboard-password-error" role="alert" className="text-copy-14 text-negative">{error}</p> : null}
        <Saves primaryType="submit" primaryLabel={saving ? 'Saving…' : 'Set password'} saving={saving} disabled={!password || !confirmation} />
      </form>
    </SettingRow>
  )
}
