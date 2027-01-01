import { Check, Minus } from 'lucide-react'

/** Only for a measured answer. Pending and unavailable results keep their own labels. */
export function AnswerSignal({ present }: { present: boolean }) {
  return <span className={`inline-flex items-center gap-2 text-label-14 ${present ? 'text-positive' : 'text-secondary'}`}>
    {present ? <Check size={16} aria-hidden="true" /> : <Minus size={16} aria-hidden="true" />}
    {present ? 'Yes' : 'No'}
  </span>
}
