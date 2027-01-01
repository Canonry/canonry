import { Fragment, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Check, ChevronDown, MoreHorizontal } from 'lucide-react'
import { useKeepInWindow } from '../../hooks/use-keep-in-window.js'
import { cn } from '../../lib/utils.js'

export interface ActionMenuItem {
  key: string
  label: string
  /** One short line under the label saying what the choice does. */
  description?: string
  disabled?: boolean
  onSelect: () => void
  /** Marks a selectable choice with a subtle Check icon on the right and aria-checked. */
  selected?: boolean
  /** One of several that can be on together, so choosing it turns it on or off. */
  toggle?: boolean
  /** Optional leading icon or logo shown to the left of the label. */
  icon?: ReactNode
  /** Optional section header divider rendered when the section changes. */
  section?: string
  /** Alias for section header divider. */
  group?: string
  /** Keep the menu open after selecting this item (for example to reveal inline inputs). */
  keepOpen?: boolean
}

export interface ActionMenuProps {
  label: ReactNode
  items: readonly ActionMenuItem[]
  disabled?: boolean
  /** Accessible name of the opened list. */
  menuLabel: string
  triggerRef?: RefObject<HTMLButtonElement | null>
  /** Horizontal alignment of the opened menu relative to the trigger button. */
  align?: 'left' | 'right'
  /** Optional leading icon rendered inside the trigger button. */
  icon?: ReactNode
  /** Three dots in place of the button, for a table row whose `label` then only names it. */
  dots?: boolean
  /** Optional custom content rendered inside the opened menu below items. */
  children?: ReactNode
  /** Optional controlled open state. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
  menuClassName?: string
}

/**
 * A button that opens a short list of choices or actions, matching v8 `.menu`
 * and `.pop`: `role="menu"` that closes on outside pointerdown, Escape (focus
 * returns to the button), focus leaving, or a choice; arrow, Home, and End
 * keys move between items.
 */
export function ActionMenu({
  label,
  items,
  disabled = false,
  menuLabel,
  triggerRef,
  align = 'left',
  icon,
  dots = false,
  children,
  open: controlledOpen,
  onOpenChange,
  className,
  menuClassName,
}: ActionMenuProps) {
  const [internalOpen, setInternalOpen] = useState(false)
  const open = controlledOpen ?? internalOpen
  const ref = useRef<HTMLDivElement>(null)
  const localTrigger = useRef<HTMLButtonElement>(null)
  const trigger = triggerRef ?? localTrigger
  const menuId = useId()
  const menuRef = useRef<HTMLDivElement>(null)
  useKeepInWindow(menuRef, open)

  const setOpen = (next: boolean | ((current: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(open) : next
    if (controlledOpen === undefined) setInternalOpen(resolved)
    if (resolved !== open) onOpenChange?.(resolved)
  }

  useEffect(() => {
    if (!open) return
    const selectedItem = ref.current?.querySelector<HTMLElement>(
      '[role^="menuitem"][aria-checked="true"]:not([disabled])',
    )
    const firstItem = ref.current?.querySelector<HTMLElement>(
      '[role^="menuitem"]:not([disabled])',
    )
    ;(selectedItem ?? firstItem)?.focus()

    const onPointerDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        if (controlledOpen === undefined) setInternalOpen(false)
        onOpenChange?.(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      if (controlledOpen === undefined) setInternalOpen(false)
      onOpenChange?.(false)
      trigger.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, trigger, controlledOpen, onOpenChange])

  return (
    <div className={cn('relative inline-flex max-w-full', className)} ref={ref}>
      <button
        ref={trigger}
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((current) => !current)}
        className={cn(
          'inline-flex min-w-0 items-center rounded-lg transition-colors hover:bg-(--picked) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--you) focus-visible:ring-offset-2 focus-visible:ring-offset-bg disabled:pointer-events-none disabled:opacity-50',
          dots
            ? 'size-8 justify-center text-secondary hover:text-primary pointer-coarse:size-11'
            : 'h-10 gap-2 whitespace-nowrap border border-(--line-control) bg-bg px-4 text-copy-15-strong text-primary pointer-coarse:min-h-11',
        )}
      >
        {dots ? <><MoreHorizontal className="size-4" aria-hidden="true" /><span className="sr-only">{label}</span></> : <>
          {icon ? (
            <span className="inline-flex size-4 shrink-0 items-center justify-center text-secondary [&_svg]:size-4" aria-hidden="true">
              {icon}
            </span>
          ) : null}
          <span className="min-w-0 truncate">{label}</span>
          <ChevronDown className="ml-0.5 size-3.5 shrink-0 text-secondary" aria-hidden="true" />
        </>}
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={menuLabel}
          className={cn(
            'absolute top-[calc(100%+8px)] z-50 grid max-h-[520px] min-w-56 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-(--line-control) bg-bg p-1.5 shadow-xl',
            align === 'right' ? 'right-0 left-auto' : 'left-0 right-auto',
            menuClassName,
          )}
          onKeyDown={(event) => {
            const target = event.target as HTMLElement
            if (!target.matches('[role^="menuitem"]')) return
            const menuItems = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])')]
            if (menuItems.length === 0) return
            const current = menuItems.indexOf(document.activeElement as HTMLElement)
            const next = event.key === 'ArrowDown' ? (current + 1) % menuItems.length
              : event.key === 'ArrowUp' ? (current - 1 + menuItems.length) % menuItems.length
                : event.key === 'Home' ? 0
                  : event.key === 'End' ? menuItems.length - 1
                    : null
            if (next === null) return
            event.preventDefault()
            menuItems[next]?.focus()
          }}
          onBlur={(event) => {
            if (!ref.current?.contains(event.relatedTarget as Node | null)) setOpen(false)
          }}
        >
          {items.map((item, index) => {
            const groupLabel = item.section ?? item.group
            const prevGroupLabel = index > 0 ? (items[index - 1]!.section ?? items[index - 1]!.group) : undefined
            const groupChanged = index > 0 && groupLabel !== prevGroupLabel
            const showDivider = groupChanged
            const showHeader = groupLabel !== undefined && groupLabel.trim().length > 0 && (index === 0 || groupChanged)
            const hasSelection = item.selected !== undefined

            return (
              <Fragment key={item.key}>
                {showDivider && (
                  <div role="separator" className="my-1 border-t border-(--line-row)" />
                )}
                {showHeader && (
                  <div role="presentation" className="px-3 pt-1.5 pb-1 text-label-13 text-secondary">
                    {groupLabel}
                  </div>
                )}
                <button
                  type="button"
                  role={!hasSelection ? 'menuitem' : item.toggle ? 'menuitemcheckbox' : 'menuitemradio'}
                  aria-checked={hasSelection ? item.selected : undefined}
                  tabIndex={-1}
                  disabled={item.disabled}
                  className={cn(
                    'flex min-h-10 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:bg-(--picked) focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11',
                    item.selected && !item.toggle && 'bg-(--picked)',
                  )}
                  onClick={() => {
                    if (!item.keepOpen) setOpen(false)
                    item.onSelect()
                  }}
                >
                  {item.icon ? (
                    <span className="inline-flex size-[18px] shrink-0 items-center justify-center text-secondary [&_img]:size-[18px] [&_svg]:size-[18px]" aria-hidden="true">
                      {item.icon}
                    </span>
                  ) : null}
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="whitespace-nowrap">{item.label}</span>
                    {item.description && (
                      <span className="text-label-13 text-secondary">{item.description}</span>
                    )}
                  </span>
                  {item.selected ? (
                    <Check className="ml-auto size-4 shrink-0 text-primary" aria-hidden="true" />
                  ) : null}
                </button>
              </Fragment>
            )
          })}
          {children}
        </div>
      )}
    </div>
  )
}
