import fs from 'node:fs'
import { anyUsersExist } from '@canonry/canonry-api-routes'
import { createClient } from '@canonry/canonry-db'
import { clearDashboardPassword, loadConfigRaw } from '../config.js'
import { isMachineFormat } from '../cli-error.js'
import { printJson } from '../cli-output.js'

/**
 * Whether this install signs in with named accounts, which replace the shared
 * dashboard password (`namedAccountsInUse` in `server.ts`). False when the
 * database cannot be read, so the answer falls back to a shared-password
 * install.
 */
function namedAccountsInUse(): boolean {
  const database = loadConfigRaw()?.database
  if (typeof database !== 'string' || !fs.existsSync(database)) return false
  try {
    const db = createClient(database)
    try {
      return anyUsersExist(db)
    } finally {
      db.$client.close()
    }
  } catch {
    // Not migrated yet, or unreadable.
    return false
  }
}

function nextStepsFor(cleared: boolean, namedAccounts: boolean): string[] {
  if (namedAccounts) {
    return [
      'This install signs in with named accounts, so the shared dashboard password is not used and clearing it does not change who can sign in.',
      'To restore an account, run "canonry user list", then "canonry user delete <name>" and "canonry user create --name <name> --role <admin|viewer>".',
    ]
  }
  if (!cleared) {
    return ['If the dashboard still asks for a password, restart the server: it keeps the password it started with.']
  }
  return [
    'Restart the server to apply the reset. Until then it still accepts the old password.',
    // On a loopback bind, any process that can open a loopback connection gets
    // in while no password is set (docs/deployment.md).
    'Then open the dashboard and set the new password right away, in Settings if the dashboard opens without asking. Until one is set, a server that listens only on this machine opens for any local connection, so stop any port forwarder (ssh -R, ngrok tcp, tailscale serve --tcp) first.',
  ]
}

export async function resetDashboardPassword(opts: { format?: string }): Promise<void> {
  const { cleared, configPath } = clearDashboardPassword()
  const namedAccounts = namedAccountsInUse()
  const nextSteps = nextStepsFor(cleared, namedAccounts)

  if (isMachineFormat(opts.format)) {
    printJson({
      reset: cleared,
      configPath,
      restartRequired: cleared && !namedAccounts,
      namedAccounts,
      nextSteps,
    })
    return
  }

  console.log(cleared
    ? `Dashboard password cleared from ${configPath}.`
    : `No dashboard password is set in ${configPath}; nothing to reset.`)
  for (const step of nextSteps) console.log(step)
}
