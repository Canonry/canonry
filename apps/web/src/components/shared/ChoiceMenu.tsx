import { ActionMenu } from './ActionMenu.js'

export interface Choice<T extends string> {
  value: T
  label: string
  /** One short line under the label. */
  description?: string
}

/** One filter of a list, or another choice of a few, as a menu. Its button says the current choice ("All positions"). */
export function ChoiceMenu<T extends string>({ label, options, value, onChange, onOpenChange, note, disabled, align, className }: {
  /** Names the opened menu, and the button while nothing is chosen. */
  label: string
  options: readonly Choice<T>[]
  value: T
  onChange: (value: T) => void
  /** For choices that load when the menu opens. Keep the function the same between renders. */
  onOpenChange?: (open: boolean) => void
  /** One line under the choices, such as "Loading accounts…". */
  note?: string
  disabled?: boolean
  align?: 'left' | 'right'
  className?: string
}) {
  return (
    <ActionMenu
      label={options.find(option => option.value === value)?.label ?? label}
      menuLabel={label}
      align={align}
      className={className}
      disabled={disabled}
      onOpenChange={onOpenChange}
      items={options.map(option => ({
        key: option.value || 'all',
        label: option.label,
        description: option.description,
        selected: option.value === value,
        onSelect: () => { if (option.value !== value) onChange(option.value) },
      }))}
    >
      {note && <div role="presentation" className="max-w-64 px-3 py-2 text-copy-14 text-secondary">{note}</div>}
    </ActionMenu>
  )
}
