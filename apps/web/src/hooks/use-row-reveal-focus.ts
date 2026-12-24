import { useCallback, useEffect, useRef } from 'react'

/** Moves keyboard focus to the first newly revealed row on Show more, or back to the control on Show fewer. */
export function useRowRevealFocus(rowCount: number) {
  const tbodyRef = useRef<HTMLTableSectionElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const pendingFocusIndexRef = useRef<number | null>(null)

  useEffect(() => {
    const focusIndex = pendingFocusIndexRef.current
    if (focusIndex === null || rowCount <= focusIndex) return
    pendingFocusIndexRef.current = null
    const row = tbodyRef.current?.querySelectorAll<HTMLTableRowElement>('tr')[focusIndex]
    const target = row?.querySelector<HTMLElement>('button, a, th, td') ?? row
    if (target) {
      if (!target.hasAttribute('tabindex') && target.tagName !== 'BUTTON' && target.tagName !== 'A') {
        target.setAttribute('tabindex', '-1')
      }
      target.focus()
    }
  }, [rowCount])

  const expectRevealAt = useCallback((index: number) => {
    pendingFocusIndexRef.current = index
  }, [])

  const restoreControlFocus = useCallback(() => {
    queueMicrotask(() => buttonRef.current?.focus())
  }, [])

  return { tbodyRef, buttonRef, expectRevealAt, restoreControlFocus }
}
