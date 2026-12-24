import { useEffect, useState } from 'react'

/** What a search box holds once typing pauses. An emptied box counts at once. */
export function useDebouncedValue(value: string, delayMs = 250): string {
  const [debounced, setDebounced] = useState(value.trim())
  const trimmed = value.trim()
  useEffect(() => {
    if (trimmed === '') {
      setDebounced('')
      return
    }
    const timer = window.setTimeout(() => setDebounced(trimmed), delayMs)
    return () => window.clearTimeout(timer)
  }, [trimmed, delayMs])
  return trimmed === '' ? '' : debounced
}
