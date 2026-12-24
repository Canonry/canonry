import type { KeyboardEvent } from 'react'

import { cn } from '../../lib/utils.js'
import { ActionMenu } from './ActionMenu.js'

/**
 * A switch between a few whole views ("Google | Bing", "Performance | Sitemaps"), in the look of the
 * `SegmentedRadioGroup`. One tab stop: the arrow keys, Home and End move and choose together.
 * The parts of one list, with their counts, are `CountTabs` instead.
 */
export function WorkspaceTabs<T extends string>({
  id, label, options, value, onChange, menuOnPhone = false, className,
}: {
  /** The panel these tabs control has the id `${id}-panel`. */
  id: string
  /** Names the switch for assistive tech. */
  label: string
  options: readonly (readonly [T, string])[]
  value: T
  onChange: (value: T) => void
  /** One menu in place of the tabs below 640px, for views whose names do not fit one row there. */
  menuOnPhone?: boolean
  className?: string
}) {
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = options.findIndex(([key]) => key === value)
    let next: number
    switch (event.key) {
      case 'ArrowRight': next = (index + 1) % options.length; break
      case 'ArrowLeft': next = (index - 1 + options.length) % options.length; break
      case 'Home': next = 0; break
      case 'End': next = options.length - 1; break
      default: return
    }
    event.preventDefault()
    onChange(options[next]![0])
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]!.focus()
  }

  return (
    <>
      <div role="tablist" aria-label={label} className={cn('segmented', menuOnPhone && 'max-sm:hidden', className)} onKeyDown={handleKeyDown}>
        {options.map(([key, name]) => (
          <button
            key={key}
            id={`${id}-${key}`}
            type="button"
            role="tab"
            aria-selected={value === key}
            aria-controls={`${id}-panel`}
            tabIndex={value === key ? 0 : -1}
            className={cn('segmented-option pointer-coarse:min-h-11', value === key && 'segmented-option-active')}
            onClick={() => onChange(key)}
          >
            {name}
          </button>
        ))}
      </div>
      {menuOnPhone ? (
        <ActionMenu
          className="sm:hidden"
          label={options.find(([key]) => key === value)?.[1] ?? label}
          menuLabel={label}
          items={options.map(([key, name]) => ({ key, label: name, selected: key === value, onSelect: () => onChange(key) }))}
        />
      ) : null}
    </>
  )
}
