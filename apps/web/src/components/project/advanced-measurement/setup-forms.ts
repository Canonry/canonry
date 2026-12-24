import { createContext, useContext, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * Where an open form says that something is typed in it, so that the setup asks before another step or page takes it
 * away. Calling it answers with the way to say that nothing is typed any more.
 */
export const UnsavedInput = createContext<() => () => void>(() => () => {})

export function useUnsavedInput(unsaved: boolean): void {
  const hold = useContext(UnsavedInput)
  useEffect(() => unsaved ? hold() : undefined, [hold, unsaved])
}

/**
 * Runs `rebase` when the saved value behind an open form changes, so that what is typed moves onto it. Saving a form
 * that still shows the older value would undo what someone else saved in the meantime.
 */
export function useRebase<Saved>(saved: Saved, rebase: (before: Saved, latest: Saved) => void): void {
  const beforeRef = useRef(saved)
  const key = JSON.stringify(saved)
  // Before the newer value is on the screen, so that the form cannot be sent without it.
  useLayoutEffect(() => {
    const before = beforeRef.current
    beforeRef.current = saved
    if (JSON.stringify(before) !== key) rebase(before, saved)
  }, [key])
}

/**
 * Takes the focus back to the button that opened a form when the form closes, unless something else has it by then.
 * What was saved can take the button's row out of a filtered list, and then the list gets the focus.
 */
export function useFocusAfter(open: boolean, openerRef: RefObject<HTMLElement | null>, listRef?: RefObject<HTMLElement | null>): void {
  const wasOpen = useRef(false)
  // The button is there, and enabled again, only once the closed form has rendered. A layout effect runs right then,
  // so no key press can fall in between.
  useLayoutEffect(() => {
    if (wasOpen.current && !open && document.activeElement === document.body) {
      const opener = openerRef.current
      ;(opener?.isConnected ? opener : listRef?.current)?.focus()
    }
    wasOpen.current = open
  }, [listRef, open, openerRef])
}
