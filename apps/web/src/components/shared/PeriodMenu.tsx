import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react'
import { CalendarDays } from 'lucide-react'
import { trackUiFilterChange } from '../../lib/ui-telemetry.js'
import { ActionMenu, type ActionMenuItem } from './ActionMenu.js'

export interface PeriodRange {
  from: string
  to: string
}

export interface PeriodMenuProps<TPeriod extends string = string> {
  /** Presets in display order, e.g. `['7d', '30d', '90d']`. */
  presets: readonly TPeriod[]
  /** Active preset, or `null` when a custom range is active. */
  value: TPeriod | null
  /** Called when a preset is picked. */
  onChange: (next: TPeriod) => void
  /** Accessible name for the opened menu. Defaults to `"Time period"`. */
  label?: string
  /** Optional custom formatter for preset labels. */
  formatPreset?: (preset: TPeriod) => string
  /** Offer an `"Other dates"` option with inline `From` and `To` date inputs. */
  allowCustomRange?: boolean
  /** One day is enough: everything from it on, or everything up to it. */
  openEnded?: boolean
  /** Active custom start date (`YYYY-MM-DD`). */
  from?: string
  /** Active custom end date (`YYYY-MM-DD`). */
  to?: string
  /** Called automatically once both `from` and `to` are valid (`from <= to`), or either of them with `openEnded`. */
  onCustomRangeChange?: (range: PeriodRange) => void
  /** Optional minimum date (`YYYY-MM-DD`) for custom range inputs. */
  minDate?: string
  /** Optional maximum date (`YYYY-MM-DD`) for custom range inputs. */
  maxDate?: string
  /** Menu alignment relative to the trigger button. Defaults to `'right'`. */
  align?: 'left' | 'right'
  disabled?: boolean
  className?: string
  triggerRef?: RefObject<HTMLButtonElement | null>
}

const PRESET_LABELS: Record<string, string> = {
  '1h': 'Last hour',
  '24h': 'Last 24 hours',
  '7d': 'Last 7 days',
  '14d': 'Last 14 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  '180d': 'Last 180 days',
  all: 'All saved days',
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function formatPeriodPresetLabel(preset: string): string {
  if (Object.hasOwn(PRESET_LABELS, preset)) return PRESET_LABELS[preset]!
  const days = /^(\d+)d$/.exec(preset)
  if (days) return `Last ${days[1]} days`
  const hours = /^(\d+)h$/.exec(preset)
  if (hours) return `Last ${hours[1]} hours`
  return preset
}

function formatDateOnlyLabel(dateStr: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim())
  if (!match) return dateStr
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const safe = new Date(year, month - 1, day, 12, 0, 0)
  if (Number.isNaN(safe.getTime())) return dateStr
  return year === new Date().getFullYear()
    ? safe.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    : safe.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

/**
 * Standardized period picker built on `ActionMenu`. Supports caller-configured
 * presets (`1h`, `24h`, `7d`, `14d`, `30d`, `90d`, `180d`, `all`) and optional inline
 * `From` / `To` date-range inputs under `"Other dates"`.
 */
export function PeriodMenu<TPeriod extends string = string>({
  presets,
  value,
  onChange,
  label = 'Time period',
  formatPreset,
  allowCustomRange = false,
  openEnded = false,
  from = '',
  to = '',
  onCustomRangeChange,
  minDate,
  maxDate,
  align = 'right',
  disabled = false,
  className,
  triggerRef,
}: PeriodMenuProps<TPeriod>) {
  const [open, setOpen] = useState(false)
  const [draftFrom, setDraftFrom] = useState(from)
  const [draftTo, setDraftTo] = useState(to)
  const [showCustomFields, setShowCustomFields] = useState(false)
  const fromInputRef = useRef<HTMLInputElement>(null)
  const fromId = useId()
  const toId = useId()

  const isRange = (first: string, last: string) => (openEnded ? Boolean(first || last) : Boolean(first && last))
    && [first, last].every(day => !day || ISO_DATE_RE.test(day))
  const isCustomActive = allowCustomRange && isRange(from, to)

  useEffect(() => {
    setDraftFrom(from)
  }, [from])

  useEffect(() => {
    setDraftTo(to)
  }, [to])

  useEffect(() => {
    if (!open) {
      setShowCustomFields(false)
    } else if (isCustomActive) {
      setShowCustomFields(true)
    }
  }, [open, isCustomActive])

  const formatOption = formatPreset ?? formatPeriodPresetLabel

  const triggerLabel = useMemo(() => {
    if (isCustomActive) {
      if (!to) return `From ${formatDateOnlyLabel(from)}`
      if (!from) return `Through ${formatDateOnlyLabel(to)}`
      return `${formatDateOnlyLabel(from)} to ${formatDateOnlyLabel(to)}`
    }
    if (value !== null) return formatOption(value)
    return 'Other dates'
  }, [isCustomActive, from, to, value, formatOption])

  const items: ActionMenuItem[] = useMemo(() => {
    const presetItems: ActionMenuItem[] = presets.map((preset) => ({
      key: preset,
      label: formatOption(preset),
      selected: !isCustomActive && value === preset,
      onSelect: () => {
        setShowCustomFields(false)
        if (isCustomActive || preset !== value) trackUiFilterChange('window')
        onChange(preset)
      },
    }))

    if (!allowCustomRange) return presetItems

    return [
      ...presetItems,
      {
        key: 'other-dates',
        label: 'Other dates',
        section: '',
        selected: isCustomActive,
        keepOpen: true,
        onSelect: () => {
          setShowCustomFields(true)
          queueMicrotask(() => fromInputRef.current?.focus())
        },
      },
    ]
  }, [presets, formatOption, isCustomActive, value, onChange, allowCustomRange])

  const handleRangeEdit = (nextFrom: string, nextTo: string) => {
    setDraftFrom(nextFrom)
    setDraftTo(nextTo)
    if (
      isRange(nextFrom, nextTo)
      && !(nextFrom && nextTo && nextFrom > nextTo)
      && (nextFrom !== from || nextTo !== to)
    ) {
      trackUiFilterChange('window')
      onCustomRangeChange?.({ from: nextFrom, to: nextTo })
    }
  }

  const invalidOrder = ISO_DATE_RE.test(draftFrom) && ISO_DATE_RE.test(draftTo) && draftFrom > draftTo

  return (
    <ActionMenu
      label={triggerLabel}
      menuLabel={label}
      icon={<CalendarDays className="size-4" />}
      items={items}
      align={align}
      disabled={disabled}
      open={open}
      onOpenChange={setOpen}
      className={className}
      menuClassName={allowCustomRange && showCustomFields ? 'min-w-[16.5rem]' : undefined}
      triggerRef={triggerRef}
    >
      {allowCustomRange && showCustomFields ? (
        <div className="mt-1 grid gap-2 border-t border-(--line-row) px-2 pt-2.5 pb-1.5">
          <div className="grid grid-cols-2 gap-2">
            <label htmlFor={fromId} className="grid gap-1">
              <span className="text-label-13 text-secondary">From</span>
              <input
                ref={fromInputRef}
                id={fromId}
                type="date"
                value={draftFrom}
                min={minDate}
                max={draftTo || maxDate}
                onChange={(event) => handleRangeEdit(event.target.value, draftTo)}
                className="h-10 w-full rounded-lg border border-(--line-control) bg-bg px-2.5 text-copy-14 text-primary outline-none transition-colors focus:border-(--you) focus:ring-1 focus:ring-(--you)"
              />
            </label>
            <label htmlFor={toId} className="grid gap-1">
              <span className="text-label-13 text-secondary">To</span>
              <input
                id={toId}
                type="date"
                value={draftTo}
                min={draftFrom || minDate}
                max={maxDate}
                onChange={(event) => handleRangeEdit(draftFrom, event.target.value)}
                className="h-10 w-full rounded-lg border border-(--line-control) bg-bg px-2.5 text-copy-14 text-primary outline-none transition-colors focus:border-(--you) focus:ring-1 focus:ring-(--you)"
              />
            </label>
          </div>
          {invalidOrder ? (
            <p className="text-label-13 text-negative">Start date must be before end date</p>
          ) : null}
        </div>
      ) : null}
    </ActionMenu>
  )
}
