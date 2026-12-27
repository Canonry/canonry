import type { ReactNode } from 'react'
import { Link, useRouter } from '@tanstack/react-router'

import { Saves } from '../shared/SettingRows.js'

/**
 * How a Google source connects, one block for Search Console and Google Analytics. Today that is the
 * Google app of this instance, or what `other` offers. A sign-in that needs neither goes here too, so
 * that both sources get it. These two stay for people who use their own credentials.
 */
export function GoogleSignIn({ appMissing, disabled, onConnect, other }: {
  /** This instance has no Google app yet, so a sign-in would be refused. */
  appMissing: boolean
  disabled: boolean
  onConnect: () => void
  other?: ReactNode
}) {
  const hasRouter = Boolean(useRouter({ warn: false }) as unknown)
  if (!appMissing) return <Saves cancel={false} primaryLabel="Connect" disabled={disabled} onSave={onConnect} extras={other} />
  return (
    <>
      <p className="text-copy-14 text-secondary">
        Configure the shared Google sign-in app in{' '}
        {hasRouter
          ? <Link to="/settings" hash="google" className="text-link hover:underline">Settings</Link>
          : <a href="/settings#google" className="text-link hover:underline">Settings</a>}{' '}
        first.
      </p>
      {other ? <Saves cancel={false} primary={other} /> : null}
    </>
  )
}
