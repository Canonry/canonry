import { createContext } from 'react'

/**
 * Where AI Visibility adds to the page's one header: the date of the check it
 * shows, and its Export button beside Run check. The page owns the title, the
 * site address and the check controls.
 */
export const VisibilityHeadTarget = createContext<{ subtitle: HTMLElement | null; actions: HTMLElement | null }>({
  subtitle: null,
  actions: null,
})
