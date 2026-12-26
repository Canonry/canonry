import { useId, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight, BookOpen, Check, CircleUserRound, LogOut, Monitor, Moon, PanelLeft, Sun } from 'lucide-react'
import { describeError } from '@canonry/canonry-contracts'

import { shouldShowDashboardResourceLinks, signOutOfAccount, viewerRoleLabel } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { useThemePreference } from '../../contexts/theme-context.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { DOCS_LINKS } from '../../lib/docs-links.js'
import { addToast } from '../../lib/toast-store.js'
import { Button } from '../ui/button.js'
import { useAnchoredMenu } from '../shared/use-anchored-menu.js'

const THEME_OPTIONS = [
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
  { value: 'system', label: 'System', Icon: Monitor },
] as const

interface AccountMenuPosition {
  bottom: number
  left: number
  width: number | undefined
  maxHeight: number
}

export interface AccountMenuProps {
  onEditMenu: () => void
  /** Renders inline controls for the mobile navigation dialog (no nested popover). */
  mobile?: boolean
  className?: string
}

export function AccountMenu({ onEditMenu, mobile = false, className }: AccountMenuProps) {
  const { account, isAdmin } = useAccount()
  const theme = useThemePreference()
  const menuId = useId()
  const currentTheme = theme?.preference ?? 'dark'

  const { open, setOpen, position, triggerRef, menuRef, close, moveFocus } =
    useAnchoredMenu<AccountMenuPosition>({
      place: rect => ({
        bottom: window.innerHeight - rect.top + 6,
        left: rect.left,
        width: rect.width > 0 ? rect.width : undefined,
        maxHeight: Math.max(200, rect.top - 12),
      }),
    })

  const roleLabel = isAdmin ? 'Workspace admin' : viewerRoleLabel()
  const displayName = account?.name ?? roleLabel
  const showRoleLine = Boolean(account)
  const showDocs = shouldShowDashboardResourceLinks()

  const handleSignOut = asyncHandler(async () => {
    try {
      await signOutOfAccount()
      window.location.reload()
    } catch (err: unknown) {
      addToast({
        title: 'Could not sign out',
        detail: describeError(err),
        tone: 'negative',
      })
    }
  })

  if (mobile) {
    return (
      <div className={className ?? 'mt-auto flex flex-col gap-2 border-t border-(--line-row) pt-3'}>
        <div className="flex items-center gap-3 px-3 py-1">
          <CircleUserRound className="size-[18px] shrink-0 text-secondary" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-copy-15-strong text-primary">{displayName}</p>
            {showRoleLine && <p className="truncate text-label-12 text-secondary">{roleLabel}</p>}
          </div>
        </div>

        <div role="group" aria-label="Theme" className="flex flex-col gap-0.5">
          <p className="px-3 pt-1 pb-0.5 text-label-13 text-secondary">Theme</p>
          {THEME_OPTIONS.map(({ value, label, Icon }) => {
            const active = currentTheme === value
            return (
              <button
                key={value}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => theme?.setPreference(value)}
                className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-copy-15-strong text-primary transition-colors hover:bg-(--picked)"
              >
                <Icon className="size-[18px] shrink-0 text-secondary" aria-hidden="true" />
                <span className="flex-1">{label}</span>
                {active && <Check className="ml-auto size-4 shrink-0 text-primary" aria-hidden="true" />}
              </button>
            )
          })}
        </div>

        <div className="border-t border-(--line-row) pt-1">
          <button
            type="button"
            onClick={onEditMenu}
            className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-copy-15-strong text-primary transition-colors hover:bg-(--picked)"
          >
            <PanelLeft className="size-[18px] shrink-0 text-secondary" aria-hidden="true" />
            <span>Edit menu</span>
          </button>
          {showDocs && (
            <a
              href={DOCS_LINKS.home}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-copy-15-strong text-primary transition-colors hover:bg-(--picked)"
            >
              <BookOpen className="size-[18px] shrink-0 text-secondary" aria-hidden="true" />
              <span className="flex-1">Documentation</span>
              <ArrowUpRight className="size-4 shrink-0 text-secondary" aria-hidden="true" />
            </a>
          )}
        </div>

        {account && (
          <div className="border-t border-(--line-row) pt-1">
            <Button
              type="button"
              variant="ghost"
              data-testid="mobile-sign-out"
              onClick={handleSignOut}
              className="min-h-11 w-full justify-start gap-3 rounded-lg px-3 text-copy-15-strong text-primary hover:bg-(--picked)"
            >
              <LogOut className="size-[18px] shrink-0 text-secondary" aria-hidden="true" />
              <span>Sign out</span>
            </Button>
          </div>
        )}
      </div>
    )
  }

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      event.preventDefault()
      close(true)
      return
    }
    moveFocus(event)
  }

  return (
    <div className={className ?? 'w-full'}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => (open ? close(false) : setOpen(true))}
        onKeyDown={event => {
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault()
            setOpen(true)
          }
        }}
        className="flex min-h-10 w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
      >
        <CircleUserRound className="size-[18px] shrink-0 text-secondary" aria-hidden="true" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-label-14-strong leading-tight text-primary" title={displayName}>
            {displayName}
          </span>
          {showRoleLine && (
            <span className="truncate text-label-12 leading-tight text-secondary">
              {roleLabel}
            </span>
          )}
        </span>
      </button>

      {open && position && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label="Account menu"
          onKeyDown={onMenuKeyDown}
          style={{
            position: 'fixed',
            bottom: position.bottom,
            left: position.left,
            width: position.width,
            maxHeight: position.maxHeight,
          }}
          className="pop z-50 grid min-w-52 overflow-y-auto rounded-xl border border-(--line-control) bg-bg p-1.5 shadow-xl"
        >
          <div role="presentation" className="px-3 pt-1.5 pb-1 text-label-13 text-secondary">
            Theme
          </div>
          {THEME_OPTIONS.map(({ value, label, Icon }) => {
            const active = currentTheme === value
            return (
              <button
                key={value}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                tabIndex={-1}
                onClick={() => {
                  theme?.setPreference(value)
                  close(true)
                }}
                className="flex min-h-10 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:bg-(--picked) focus-visible:outline-none pointer-coarse:min-h-11"
              >
                <Icon className="size-[18px] shrink-0 text-secondary" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{label}</span>
                {active && (
                  <Check className="ml-auto size-4 shrink-0 text-primary" aria-hidden="true" />
                )}
              </button>
            )
          })}

          <div role="separator" className="my-1 border-t border-(--line-row)" />

          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              close(false)
              onEditMenu()
            }}
            className="flex min-h-10 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:bg-(--picked) focus-visible:outline-none pointer-coarse:min-h-11"
          >
            <PanelLeft className="size-[18px] shrink-0 text-secondary" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">Edit menu</span>
          </button>
          {showDocs && (
            <a
              href={DOCS_LINKS.home}
              target="_blank"
              rel="noopener noreferrer"
              role="menuitem"
              tabIndex={-1}
              onClick={() => close(false)}
              className="flex min-h-10 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:bg-(--picked) focus-visible:outline-none pointer-coarse:min-h-11"
            >
              <BookOpen className="size-[18px] shrink-0 text-secondary" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">Documentation</span>
              <ArrowUpRight className="size-4 shrink-0 text-secondary" aria-hidden="true" />
            </a>
          )}

          {account && (
            <>
              <div role="separator" className="my-1 border-t border-(--line-row)" />
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  close(false)
                  handleSignOut()
                }}
                className="flex min-h-10 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:bg-(--picked) focus-visible:outline-none pointer-coarse:min-h-11"
              >
                <LogOut className="size-[18px] shrink-0 text-secondary" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">Sign out</span>
              </button>
            </>
          )}
        </div>,
        document.body,
      )}
    </div>
  )
}
