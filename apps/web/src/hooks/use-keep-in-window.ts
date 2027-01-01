import { useEffect, useLayoutEffect, type RefObject } from 'react'

/** The room an opened menu keeps from both sides of the window. */
const WINDOW_GAP = 16

function slideInside(menu: HTMLElement | null) {
  if (!menu) return
  menu.style.translate = ''
  const { left, right } = menu.getBoundingClientRect()
  const past = Math.max(0, right - (document.documentElement.clientWidth - WINDOW_GAP))
  const shift = left - past < WINDOW_GAP ? WINDOW_GAP - left : -past
  if (shift) menu.style.translate = `${shift}px`
}

/** Slides an opened menu sideways, so all of it stays inside the window whatever side its button is on. */
export function useKeepInWindow(ref: RefObject<HTMLElement | null>, open: boolean) {
  // After every render: opening its own dates makes a menu wider.
  useLayoutEffect(() => slideInside(ref.current))
  useEffect(() => {
    if (!open) return
    const onResize = () => slideInside(ref.current)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [open, ref])
}
