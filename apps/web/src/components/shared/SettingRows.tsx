import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react'
import { Check, ChevronRight, Copy } from 'lucide-react'
import { describeError } from '@canonry/canonry-contracts'
import { asyncHandler } from '../../lib/async-handler.js'
import { cn } from '../../lib/utils.js'
import { SettingAgentPanel, SettingAgentRowButton, useSettingAgentHelp } from './SettingAgent.js'

export interface SettingSectionProps {
  /** Section heading (`text-heading-18`). Omit for an unnamed group of rows. */
  title?: ReactNode
  /** Optional muted description shown under the heading. */
  description?: ReactNode
  id?: string
  className?: string
  children: ReactNode
}

/**
 * A group of expandable settings rows separated by hairline rules (`.opts`).
 */
export function SettingSection({ title, description, id, className, children }: SettingSectionProps) {
  const headingId = useId()

  return (
    <section
      id={id}
      aria-labelledby={title ? headingId : undefined}
      className={cn('group/opts [&+&]:mt-14', className)}
    >
      {title ? (
        <h2 id={headingId} className="mx-0 mb-2 text-heading-18 text-primary">
          {title}
        </h2>
      ) : null}
      {description ? (
        <p className="mb-3 max-w-[640px] text-copy-14 text-secondary">
          {description}
        </p>
      ) : null}
      <div className="border-t border-(--line-control)">
        {children}
      </div>
    </section>
  )
}

export interface SettingRowProps {
  id?: string
  /** Setting name displayed in the left column. */
  name: ReactNode
  /** Optional 20px icon or brand mark shown beside the setting name. */
  mark?: ReactNode
  /** Primary current value summary shown in the middle column. */
  value?: ReactNode
  /** Quiet muted suffix beside the current value (e.g. "3 projects", "Two commands"). */
  quiet?: ReactNode
  /** Controlled open state. Leave undefined for uncontrolled toggle state. */
  open?: boolean
  defaultOpen?: boolean
  onToggle?: (nextOpen: boolean) => void
  /** Ref forwarded to the expandable row trigger button (e.g. to restore focus on Cancel). */
  buttonRef?: Ref<HTMLButtonElement>
  disabled?: boolean
  className?: string
  children?: ReactNode
}

function summaryText(value: ReactNode, quiet: ReactNode): string | undefined {
  const parts = [value, quiet].filter(
    (part): part is string | number => typeof part === 'string' || typeof part === 'number',
  )
  return parts.length > 0 ? parts.join(' ') : undefined
}

/**
 * One expandable settings row (`.opt`) that opens its edit panel (`.edit`) in place.
 */
export function SettingRow({
  id,
  name,
  mark,
  value,
  quiet,
  open,
  defaultOpen = false,
  onToggle,
  buttonRef,
  disabled = false,
  className,
  children,
}: SettingRowProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen)
  const isOpen = open ?? uncontrolledOpen
  const generatedId = useId()
  const triggerId = id ? `${id}-trigger` : `${generatedId}-trigger`
  const panelId = id ? `${id}-panel` : `${generatedId}-panel`
  const hasValue = value !== undefined && value !== null && value !== ''
  const hasQuiet = quiet !== undefined && quiet !== null && quiet !== ''
  const valueTitle = summaryText(value, quiet)
  const agentHelp = useSettingAgentHelp(id)
  const showRowPrompt = agentHelp?.available === true && !isOpen && !disabled

  function handleToggle() {
    const nextOpen = !isOpen
    if (open === undefined) setUncontrolledOpen(nextOpen)
    onToggle?.(nextOpen)
  }

  return (
    <div id={id} className={cn('relative border-b border-(--line-row)', className)}>
      <button
        ref={buttonRef}
        id={triggerId}
        type="button"
        disabled={disabled}
        aria-expanded={isOpen}
        aria-controls={panelId}
        onClick={handleToggle}
        className={cn(
          'group/opt-btn grid w-full min-h-16 grid-cols-[minmax(0,336px)_minmax(0,1fr)_32px] items-center gap-6 text-left',
          'max-sm:grid-cols-[minmax(0,1fr)_32px] max-sm:gap-x-3 max-sm:gap-y-1 max-sm:py-3',
          'rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)',
          'disabled:cursor-not-allowed disabled:opacity-50',
        )}
      >
        <span className={cn('flex min-w-0 items-center gap-3.5 text-copy-15-strong text-primary', showRowPrompt && 'max-sm:pr-11')}>
          {mark ? (
            <span
              data-setting-mark=""
              aria-hidden="true"
              className="grid size-5 shrink-0 place-items-center text-secondary [&>img]:size-5 [&>svg]:size-5"
            >
              {mark}
            </span>
          ) : null}
          <span className="truncate">{name}</span>
        </span>
        <span
          title={valueTitle}
          className={cn(
            'flex min-w-0 items-center gap-4 text-copy-15 text-primary max-sm:col-start-1 max-sm:row-start-2',
            showRowPrompt && 'pr-32 max-sm:pr-11',
          )}
        >
          {hasValue ? <span className="truncate">{value}</span> : null}
          {hasQuiet ? <span className="truncate text-copy-14 text-secondary">{quiet}</span> : null}
        </span>
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'mx-2 size-4 shrink-0 text-secondary transition-transform duration-150 group-hover/opt-btn:text-primary',
            isOpen && 'rotate-90 text-primary',
          )}
        />
      </button>
      {showRowPrompt ? <SettingAgentRowButton prompt={agentHelp.prompt} describedBy={triggerId} onFailed={handleToggle} /> : null}
      {isOpen ? (
        <div
          id={panelId}
          role="region"
          aria-labelledby={triggerId}
          data-opened=""
          className={cn(
            'grid max-w-[920px] gap-6 pt-2 pb-8 max-sm:pl-0',
            mark ? 'pl-[34px]' : 'group-has-[[data-setting-mark]]/opts:pl-[34px]',
            '[&>p]:max-w-[640px] [&>p]:text-copy-15 [&>p]:text-secondary',
          )}
        >
          {agentHelp ? <SettingAgentPanel help={agentHelp} /> : null}
          {children}
        </div>
      ) : null}
    </div>
  )
}

export interface FieldsProps {
  /** Stack fields in a single full-width column (matches `.fields.one`). */
  one?: boolean
  className?: string
  children: ReactNode
}

/**
 * Responsive flex-wrap row group for form fields (`.fields`).
 */
export function Fields({ one = false, className, children }: FieldsProps) {
  return (
    <div
      className={cn(
        one ? 'grid grid-cols-1 gap-y-5 [&>*]:w-full [&>*]:max-w-none' : 'flex flex-wrap items-start gap-x-6 gap-y-5',
        className,
      )}
    >
      {children}
    </div>
  )
}

export interface FieldProps {
  label: ReactNode
  /** Field width preset matching parts.css (`.field`, `.wide`, `.third`). */
  size?: 'normal' | 'wide' | 'third'
  wide?: boolean
  third?: boolean
  /** Optional muted help or hint text below the control. */
  help?: ReactNode
  /** Alias for `help`. */
  hint?: ReactNode
  /** Optional inline validation or submission error below the control. */
  error?: ReactNode
  /** Set when wrapping a custom control that already defines its own `id`. */
  htmlFor?: string
  hidden?: boolean
  className?: string
  children: ReactNode
}

const FIELD_CONTROL_CLASSES = [
  '[&_input:not([type=checkbox]):not([type=radio])]:h-10 [&_input:not([type=checkbox]):not([type=radio])]:w-full [&_input:not([type=checkbox]):not([type=radio])]:rounded-lg [&_input:not([type=checkbox]):not([type=radio])]:border [&_input:not([type=checkbox]):not([type=radio])]:border-(--line-control) [&_input:not([type=checkbox]):not([type=radio])]:bg-bg [&_input:not([type=checkbox]):not([type=radio])]:px-3 [&_input:not([type=checkbox]):not([type=radio])]:text-copy-15 [&_input:not([type=checkbox]):not([type=radio])]:text-primary [&_input:not([type=checkbox]):not([type=radio])]:placeholder:text-secondary',
  '[&_input:not([type=checkbox]):not([type=radio]):focus]:border-(--you) [&_input:not([type=checkbox]):not([type=radio]):focus]:outline-none [&_input:not([type=checkbox]):not([type=radio]):focus]:ring-1 [&_input:not([type=checkbox]):not([type=radio]):focus]:ring-(--you)',
  '[&_input:not([type=checkbox]):not([type=radio]):disabled]:cursor-not-allowed [&_input:not([type=checkbox]):not([type=radio]):disabled]:opacity-50',
  '[&_textarea]:w-full [&_textarea]:min-h-20 [&_textarea]:rounded-lg [&_textarea]:border [&_textarea]:border-(--line-control) [&_textarea]:bg-bg [&_textarea]:px-3 [&_textarea]:py-2 [&_textarea]:text-copy-15 [&_textarea]:text-primary [&_textarea]:placeholder:text-secondary [&_textarea]:resize-y',
  '[&_textarea:focus]:border-(--you) [&_textarea:focus]:outline-none [&_textarea:focus]:ring-1 [&_textarea:focus]:ring-(--you)',
  '[&_textarea:disabled]:cursor-not-allowed [&_textarea:disabled]:opacity-50',
  '[&_select]:h-10 [&_select]:w-full [&_select]:rounded-lg [&_select]:border [&_select]:border-(--line-control) [&_select]:bg-bg [&_select]:px-3 [&_select]:text-copy-15 [&_select]:text-primary',
  '[&_select:focus]:border-(--you) [&_select:focus]:outline-none [&_select:focus]:ring-1 [&_select:focus]:ring-(--you)',
  '[&_select:disabled]:cursor-not-allowed [&_select:disabled]:opacity-50',
].join(' ')

/**
 * Labeled control slot with v8 input/select/textarea styling and optional muted hint (`.field`).
 */
export function Field({
  label,
  size = 'normal',
  wide = false,
  third = false,
  help,
  hint,
  error,
  htmlFor,
  hidden = false,
  className,
  children,
}: FieldProps) {
  const widthClass = size === 'wide' || wide
    ? 'w-full max-w-[664px]'
    : size === 'third' || third
      ? 'w-[200px] max-w-full'
      : 'w-[320px] max-w-full'
  const hintNode = help ?? hint
  const wrapperClass = cn('grid gap-1.5', widthClass, FIELD_CONTROL_CLASSES, hidden && 'hidden', className)
  const content = (
    <>
      {children}
      {error ? <small role="alert" className="text-copy-14 text-negative">{error}</small> : null}
      {hintNode ? <small className="text-copy-14 text-secondary">{hintNode}</small> : null}
    </>
  )

  if (htmlFor) {
    return (
      <div hidden={hidden} className={wrapperClass}>
        <label htmlFor={htmlFor} className="text-copy-15-strong text-primary">
          {label}
        </label>
        {content}
      </div>
    )
  }

  return (
    <label hidden={hidden} className={wrapperClass}>
      <span className="text-copy-15-strong text-primary">{label}</span>
      {content}
    </label>
  )
}

export interface SavesProps {
  /** Label for the primary action button (defaults to "Save"). */
  primaryLabel?: string
  onSave?: () => void
  primaryType?: 'button' | 'submit'
  saving?: boolean
  disabled?: boolean
  /** Render the primary action in destructive negative styling ("It can't be undone"). */
  destructive?: boolean
  /** Custom primary button node replacing the default button. */
  primary?: ReactNode
  /** Label for the quiet secondary cancel/reset button (defaults to "Cancel"). */
  cancelLabel?: string
  onCancel?: () => void
  /** Custom cancel button node, or `false` to omit. */
  cancel?: ReactNode | false
  /** Inline status or error message shown beside the action buttons. */
  status?: ReactNode
  statusTone?: 'neutral' | 'positive' | 'negative' | 'caution'
  /** Secondary actions aligned to the trailing edge (e.g. Test it, Disconnect). */
  extras?: ReactNode
  className?: string
  children?: ReactNode
}

const STATUS_TONE_CLASS = {
  neutral: 'text-secondary',
  positive: 'text-positive',
  negative: 'text-negative',
  caution: 'text-caution',
} as const

/**
 * Action bar for open setting rows: primary save, quiet cancel/reset, inline status, and trailing extras (`.saves`).
 */
export function Saves({
  primaryLabel = 'Save',
  onSave,
  primaryType = 'button',
  saving = false,
  disabled = false,
  destructive = false,
  primary,
  cancelLabel = 'Cancel',
  onCancel,
  cancel,
  status,
  statusTone = 'neutral',
  extras,
  className,
  children,
}: SavesProps) {
  const showDefaultPrimary = primary === undefined && (onSave !== undefined || primaryType === 'submit')
  const showDefaultCancel = cancel !== false && cancel === undefined && onCancel !== undefined
  const trailing = extras ?? children

  return (
    <div className={cn('flex flex-wrap items-center gap-3', className)}>
      {primary !== undefined ? primary : showDefaultPrimary ? (
        <button
          type={primaryType}
          disabled={disabled || saving}
          onClick={onSave}
          className={cn(
            'inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-4 text-copy-15-strong transition-opacity',
            'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)',
            'disabled:pointer-events-none disabled:opacity-50',
            destructive
              ? 'border border-(--line-control) bg-transparent text-negative hover:bg-(--picked)'
              : 'bg-accent text-on-inverse hover:opacity-90',
          )}
        >
          {primaryLabel}
        </button>
      ) : null}

      {cancel !== false && cancel !== undefined ? cancel : showDefaultCancel ? (
        <button
          type="button"
          disabled={saving}
          onClick={onCancel}
          className={cn(
            'inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors',
            'hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)',
            'disabled:pointer-events-none disabled:opacity-50',
          )}
        >
          {cancelLabel}
        </button>
      ) : null}

      {status ? (
        <span
          role={statusTone === 'negative' ? 'alert' : 'status'}
          className={cn('text-copy-14', STATUS_TONE_CLASS[statusTone])}
        >
          {status}
        </span>
      ) : null}

      {trailing ? (
        <>
          <span className="flex-1" />
          <div className="flex flex-wrap items-center gap-3">{trailing}</div>
        </>
      ) : null}
    </div>
  )
}

/** The checkbox of a `Tick`, for a list or table whose row already names it. */
export function TickBox({ onChange, ...input }: {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  id?: string
  name?: string
  'aria-label'?: string
}) {
  return (
    <span className="relative inline-flex size-[18px] shrink-0 items-center justify-center">
      <input
        {...input}
        type="checkbox"
        onChange={event => onChange(event.target.checked)}
        className={cn(
          'peer size-full appearance-none rounded-[5px] border border-secondary bg-bg cursor-pointer transition-colors',
          'checked:border-transparent checked:bg-(--you)',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)',
          'disabled:cursor-not-allowed forced-colors:appearance-auto',
        )}
      />
      <Check
        aria-hidden="true"
        strokeWidth={2.5}
        className="pointer-events-none absolute hidden size-3 text-bg peer-checked:block forced-colors:hidden"
      />
    </span>
  )
}

export interface TickProps {
  label: ReactNode
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  /** Quiet secondary note aligned on the row. */
  quiet?: ReactNode
  id?: string
  name?: string
  hidden?: boolean
  className?: string
}

/**
 * Accessible styled checkbox row (`.tick`).
 */
export function Tick({
  label,
  checked,
  onChange,
  disabled = false,
  quiet,
  id,
  name,
  hidden = false,
  className,
}: TickProps) {
  return (
    <label
      hidden={hidden}
      className={cn(
        'flex min-h-10 cursor-pointer items-center gap-3',
        disabled && 'cursor-not-allowed opacity-60',
        hidden && 'hidden',
        className,
      )}
    >
      <TickBox id={id} name={name} checked={checked} disabled={disabled} onChange={onChange} />
      <span className="min-w-0 flex-1 text-copy-15-strong text-primary">{label}</span>
      {quiet ? <>{' '}<span className="text-copy-14 text-secondary">{quiet}</span></> : null}
    </label>
  )
}

export interface TicksProps {
  /** Stack checkboxes vertically as 52px rows separated by hairlines (`.ticks.rows`). */
  rows?: boolean
  /** Accessible group name when grouping related checkboxes. */
  label?: string
  className?: string
  children: ReactNode
}

/**
 * Container for `Tick` checkboxes (`.ticks` and `.ticks.rows`).
 */
export function Ticks({ rows = false, label, className, children }: TicksProps) {
  return (
    <div
      role={label ? 'group' : undefined}
      aria-label={label}
      className={cn(
        rows
          ? 'grid gap-0 [&>label]:min-h-[52px] [&>label]:py-3 [&>label]:border-b [&>label]:border-(--line-row) [&>label:last-child]:border-b-0'
          : 'flex flex-wrap gap-x-8 gap-y-1',
        className,
      )}
    >
      {children}
    </div>
  )
}

export interface CopyBoxProps {
  /** Command, URL, or one-time secret displayed in monospace and copied on click. */
  value: string
  copyLabel?: string
  copiedLabel?: string
  onCopy?: () => void
  /** Wrap long values onto multiple lines instead of horizontal scrolling. */
  wrap?: boolean
  className?: string
}

/**
 * Monospace code or one-time secret box paired with a Copy button (`.copy`).
 */
export function CopyBox({
  value,
  copyLabel = 'Copy',
  copiedLabel = 'Copied',
  onCopy,
  wrap = false,
  className,
}: CopyBoxProps) {
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState<string | null>(null)
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (resetTimerRef.current !== null) clearTimeout(resetTimerRef.current)
  }, [])

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopyError(null)
      setCopied(true)
      if (resetTimerRef.current !== null) clearTimeout(resetTimerRef.current)
      resetTimerRef.current = setTimeout(() => setCopied(false), 1800)
      onCopy?.()
    } catch (err) {
      setCopied(false)
      setCopyError(err instanceof TypeError ? 'Copy unavailable. Select and copy manually.' : describeError(err))
    }
  }

  return (
    <div className={cn('grid gap-1.5', className)}>
      <div className="flex items-center gap-3">
        <code
          className={cn(
            'min-w-0 flex-1 max-w-[640px] rounded-lg bg-(--card) px-3.5 font-mono text-copy-14 text-primary',
            wrap
              ? 'py-2.5 whitespace-pre-wrap break-all leading-[22px]'
              : 'flex h-10 items-center overflow-x-auto whitespace-nowrap',
          )}
        >
          {value}
        </code>
        <button
          type="button"
          onClick={asyncHandler(handleCopy)}
          className={cn(
            'inline-flex h-10 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors',
            'hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)',
          )}
        >
          {copied ? <Check className="size-4 text-positive" aria-hidden="true" /> : <Copy className="size-4 text-secondary" aria-hidden="true" />}
          <span>{copied ? copiedLabel : copyLabel}</span>
        </button>
      </div>
      <span className="sr-only" aria-live="polite">
        {copied ? copiedLabel : ''}
      </span>
      {copyError ? (
        <span role="status" className="text-copy-14 text-negative">
          {copyError}
        </span>
      ) : null}
    </div>
  )
}
