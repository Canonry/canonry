import { useEffect } from 'react'

const CANCEL_EVENTS: ReadonlyArray<keyof WindowEventMap> = ['wheel', 'touchstart', 'pointerdown', 'keydown']

/**
 * Scrolls to a Settings section when the URL hash targets it, re-anchoring once
 * after async sections above settle unless the operator already interacted or
 * moved to a different hash. Also responds to in-place `hashchange` events.
 */
export function useHashAnchorScroll(anchorId: string): void {
  useEffect(() => {
    const targetHash = `#${anchorId}`
    let timer: number | undefined
    let cancelled = false
    let listeningForCancel = false

    const stopCancelListeners = () => {
      if (!listeningForCancel) return
      listeningForCancel = false
      for (const event of CANCEL_EVENTS) window.removeEventListener(event, cancel)
    }

    const cancel = () => {
      cancelled = true
      stopCancelListeners()
    }

    const scrollNow = () => {
      const target = document.getElementById(anchorId) as { scrollIntoView?: (arg?: ScrollIntoViewOptions) => void } | null
      if (typeof target?.scrollIntoView === 'function') target.scrollIntoView({ block: 'start' })
    }

    const alignToHash = () => {
      if (timer !== undefined) {
        window.clearTimeout(timer)
        timer = undefined
      }
      stopCancelListeners()
      if (window.location.hash !== targetHash) return
      cancelled = false
      scrollNow()
      listeningForCancel = true
      for (const event of CANCEL_EVENTS) window.addEventListener(event, cancel, { passive: true, once: true })
      timer = window.setTimeout(() => {
        timer = undefined
        stopCancelListeners()
        if (!cancelled && window.location.hash === targetHash) scrollNow()
      }, 350)
    }

    alignToHash()
    window.addEventListener('hashchange', alignToHash)
    return () => {
      window.removeEventListener('hashchange', alignToHash)
      if (timer !== undefined) window.clearTimeout(timer)
      stopCancelListeners()
    }
  }, [anchorId])
}
