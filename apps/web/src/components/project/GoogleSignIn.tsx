import type { ReactNode } from 'react'
import { Link, useRouter } from '@tanstack/react-router'
import { GoogleApps, type GoogleApp } from '@canonry/canonry-contracts'

import { InfoTooltip } from '../shared/InfoTooltip.js'
import { Saves } from '../shared/SettingRows.js'

/** Where someone adds the Google app of their own. */
export function GoogleAppSettingsLink({ children }: { children: ReactNode }) {
  const hasRouter = Boolean(useRouter({ warn: false }) as unknown)
  return hasRouter
    ? <Link to="/settings" hash="google" className="text-link hover:underline">{children}</Link>
    : <a href="/settings#google" className="text-link hover:underline">{children}</a>
}

/** What Canonry's sign-in service does with a sign-in. Keep it in step with canonry.ai/privacy. */
export function SignInServiceNote() {
  return (
    <>
      The sign-in passes through connect.canonry.ai, which does not save your Google access or receive your reports.{' '}
      <a href="https://canonry.ai/privacy" target="_blank" rel="noreferrer" className="text-link hover:underline">Privacy</a>.
    </>
  )
}

/** Beside every button that signs in with the Google app built into Canonry. Keep it in step with canonry.ai/privacy. */
export function OneClickSignInHelp() {
  return (
    <InfoTooltip text="Saves you a lot of time: no need to set up a Google app of your own. Our sign-in service doesn't save your Google access or your data. Your own Canonry keeps them." />
  )
}

/**
 * How a Google source connects, one block for Search Console and Google Analytics: with the Google app
 * of this instance, with the one built into Canonry, or with what `other` offers. The built-in one only
 * reads, so your own app stays on offer beside it.
 */
export function GoogleSignIn({ type, app, disabled, onConnect, other }: {
  type: 'gsc' | 'ga4'
  /** The app a sign-in would use (`googleSignInApp`). Null: this instance has none yet, so it would be refused. */
  app: GoogleApp | null
  disabled: boolean
  onConnect: () => void
  other?: ReactNode
}) {
  if (app === GoogleApps.own) return <Saves cancel={false} primaryLabel="Connect" disabled={disabled} onSave={onConnect} extras={other} />
  if (app === GoogleApps.canonry) {
    return (
      <>
        <Saves cancel={<OneClickSignInHelp />} primaryLabel="Sign in with Google" disabled={disabled} onSave={onConnect} extras={other} />
        <p className="text-copy-14 text-secondary">
          Canonry can only read your data this way. <SignInServiceNote />
          {type === 'gsc' ? <> To submit sitemaps or request indexing, <GoogleAppSettingsLink>use your own Google app</GoogleAppSettingsLink>.</> : null}
        </p>
      </>
    )
  }
  return (
    <>
      <p className="text-copy-14 text-secondary">
        Configure the shared Google sign-in app in <GoogleAppSettingsLink>Settings</GoogleAppSettingsLink> first.
      </p>
      {other ? <Saves cancel={false} primary={other} /> : null}
    </>
  )
}
