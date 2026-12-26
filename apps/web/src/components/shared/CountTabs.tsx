import type { KeyboardEvent } from 'react'

import { cn } from '../../lib/utils.js'
import { ActionMenu } from './ActionMenu.js'

export interface CountTab<T extends string> {
  key: T
  label: string
  /** The rows it holds, as text where that is not an exact number ("100+"). Absent while they are not known, and for a tab that counts nothing. */
  count?: number | string | null
}

const TAB_CLASS = 'inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-copy-15-strong whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11'

/** The look of one of them, also for a form's own filter, whose choices are no tabs. */
export function countTabClass(selected: boolean): string {
  return cn(TAB_CLASS, selected ? 'bg-(--picked) text-primary' : 'text-secondary hover:bg-(--row-fill) hover:text-primary')
}

function rowCount({ count }: Pick<CountTab<string>, 'count'>): string {
  return typeof count === 'number' ? count.toLocaleString('en-US') : count ?? ''
}

export function CountTabLabel({ label, count }: Pick<CountTab<string>, 'label' | 'count'>) {
  const rows = rowCount({ count })
  return rows ? <>{`${label} `}<span className="font-normal tabular-nums text-secondary">{rows}</span></> : label
}

/**
 * The parts of one list with how many rows each holds: "All 12 | Lost 8 | Gained 2".
 * Every list of the app wears these tabs. A switch between whole views is
 * `WorkspaceTabs` instead, so the two never look alike.
 */
export function CountTabs<T extends string>({
  id,
  label,
  tabs,
  value,
  onChange,
  menuOnPhone = false,
  className,
}: {
  /** The panel these tabs control has the id `${id}-panel`. */
  id?: string
  /** Names the list for assistive tech. */
  label: string
  tabs: readonly CountTab<T>[]
  value: T
  onChange: (value: T) => void
  /** One menu in place of the tabs below 640px, for a list with many of them. */
  menuOnPhone?: boolean
  className?: string
}) {
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = tabs.findIndex(tab => tab.key === value)
    let next: number
    switch (event.key) {
      case 'ArrowRight': next = (index + 1) % tabs.length; break
      case 'ArrowLeft': next = (index - 1 + tabs.length) % tabs.length; break
      case 'Home': next = 0; break
      case 'End': next = tabs.length - 1; break
      default: return
    }
    event.preventDefault()
    onChange(tabs[next]!.key)
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]!.focus()
  }

  const list = (
    <div
      role="tablist"
      aria-label={label}
      className={cn('flex min-w-0 flex-wrap items-center gap-1', menuOnPhone && 'max-sm:hidden', className)}
      onKeyDown={handleKeyDown}
    >
      {tabs.map(tab => {
        const selected = tab.key === value
        return (
          <button
            key={tab.key}
            id={id && `${id}-${tab.key}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={id && `${id}-panel`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.key)}
            className={countTabClass(selected)}
          >
            <CountTabLabel label={tab.label} count={tab.count} />
          </button>
        )
      })}
    </div>
  )
  if (!menuOnPhone) return list
  const name = (tab: CountTab<T>) => [tab.label, rowCount(tab)].filter(Boolean).join(' ')
  const current = tabs.find(tab => tab.key === value)
  return (
    <>
      {list}
      <ActionMenu
        className="sm:hidden"
        label={current ? name(current) : label}
        menuLabel={label}
        items={tabs.map(tab => ({ key: tab.key, label: name(tab), selected: tab.key === value, onSelect: () => onChange(tab.key) }))}
      />
    </>
  )
}
