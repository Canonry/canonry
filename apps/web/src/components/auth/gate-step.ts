/** What the named-account read said. `unused`: the install has no accounts, or refused the read. `none`: no answer came. */
export type AccountAnswer = 'signed-in' | 'signed-out' | 'unused' | 'none'
/**
 * What the older shared-password read said. `local`: no password exists yet, and this browser, on the server's own
 * machine, needs none. `first-run`: no password exists yet and one is needed. `none`: no answer came.
 */
export type SessionAnswer = 'signed-in' | 'signed-out' | 'local' | 'first-run' | 'refused' | 'none'

export type GateStep =
  | 'open-account' | 'open-embed' | 'check-access' | 'use-setup-link' | 'open-locally' | 'ask-again'
  | 'account-form' | 'setup-form' | 'password-form'

/**
 * What the gate does once both reads are settled. The account answer wins when
 * accounts are in use. No answer is not a "no": it never leads to a form, so a
 * visitor of the public demo, which has no password, is never asked for one.
 */
export function gateStep(account: AccountAnswer, session: SessionAnswer, embed: boolean, setupLink: boolean): GateStep {
  if (account === 'signed-in') return 'open-account'
  if (account === 'signed-out') return 'account-form'
  if (session === 'none') return 'ask-again'
  if (session === 'signed-in') return embed ? 'open-embed' : 'check-access'
  if (session === 'local') return setupLink ? 'use-setup-link' : 'open-locally'
  if (session === 'first-run') return setupLink ? 'use-setup-link' : 'setup-form'
  // An install with accounts answers "signed out" here to everyone, so only
  // the account answer can say which form is the right one.
  if (session === 'signed-out' && account === 'none') return 'ask-again'
  return 'password-form'
}
