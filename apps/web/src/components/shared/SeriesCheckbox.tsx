import { Check } from 'lucide-react'

export function SeriesCheckbox({ color, label, checked, disabled, onChange }: {
  color: string
  label: string
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}) {
  return <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center" style={{ color }}>
    <input type="checkbox" aria-label={label} className="peer size-full" style={{ accentColor: color }}
      checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} />
    <Check size={11} strokeWidth={3} className="pointer-events-none absolute hidden text-bg peer-checked:block forced-colors:hidden" aria-hidden="true" />
  </span>
}
