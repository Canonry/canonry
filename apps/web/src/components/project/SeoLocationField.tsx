import { useState } from 'react'
import type { SeoLocationOption } from '@canonry/canonry-contracts'

const field = 'setup-input min-w-0 w-full text-label-14 pointer-coarse:min-h-11'

/** Suggestions belong to the selected connection. Do not infer geography from a project or Property. */
export function SeoLocationField({ value, onChange, locations }: {
  value: string
  onChange: (code: string) => void
  locations?: readonly SeoLocationOption[]
}) {
  const [manual, setManual] = useState(false)
  const known = locations?.some(location => String(location.code) === value)
  const custom = manual || (value !== '' && !known)
  const hasChoices = Boolean(locations?.length)
  return <div className="min-w-0 space-y-3">
    {hasChoices && <label className="block space-y-1.5 text-label-14">
      <span>Search location</span>
      <select className={field} value={custom ? 'custom' : value} required onChange={event => {
        const selection = event.currentTarget.value
        setManual(selection === 'custom')
        onChange(selection === 'custom' ? '' : selection)
      }}>
        <option disabled value="">Choose a country or region</option>
        {locations?.map(({ code, label }) => <option key={code} value={code}>{label} · {code}</option>)}
        <option value="custom">Enter another location code</option>
      </select>
    </label>}
    {(!hasChoices || custom) && <label className="block space-y-1.5 text-label-14">
      <span>Provider location code</span>
      <input type="number" className={field} min={1} step={1} required value={value} onChange={event => onChange(event.currentTarget.value)} />
    </label>}
  </div>
}
