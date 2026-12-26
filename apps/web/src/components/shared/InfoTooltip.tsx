import { useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle } from 'lucide-react'
import { useTooltipPosition } from '../../hooks/use-tooltip-position.js'
import { cn } from '../../lib/utils.js'

/**
 * Inline help affordance. The trigger is a real <button> so it is reachable by
 * keyboard and exposes the explanatory copy to assistive tech — either via its
 * accessible name (`aria-label`) in icon mode, or via `aria-describedby` on a
 * word/number trigger (`children` or `trigger="word"`). Hover, focus, click
 * (touch), and Escape all toggle it.
 *
 * `tone="caution"` with a short `label` is a caveat: a warning icon and a few
 * words beside a figure, with the sentence in the bubble. `text` must start
 * with `label`, so the visible words are part of the accessible name.
 */
export function InfoTooltip({
  text,
  placement = 'top',
  tone = 'info',
  label,
  children,
  trigger,
  className,
}: {
  text: string
  placement?: 'top' | 'bottom'
  tone?: 'info' | 'caution'
  /** Visible words beside the icon, three or four at most. */
  label?: string
  /** Word or value trigger content; renders with subtle dotted underline and no (i) circle icon. */
  children?: ReactNode
  /** Trigger presentation: 'icon' (legacy default) or 'word' (implied when `children` is provided). */
  trigger?: 'icon' | 'word'
  className?: string
}) {
  const tooltipId = useId()
  const { open, triggerRef, bubbleRef, style, show, hide, hideAfterPointerLeaves } = useTooltipPosition(placement, '14rem')
  const wasOpenBeforePointer = useRef(false)
  const hasChildren = children !== undefined && children !== null && children !== false
  const isWordTrigger = trigger === 'word' || (trigger === undefined && hasChildren)
  const wordContent = hasChildren ? children : label
  const hasVisibleWord = hasChildren || (label !== undefined && label !== '')

  return (
    <span
      className={cn('info-tooltip-wrapper', isWordTrigger && 'ml-0', className)}
      onMouseEnter={show}
      onMouseLeave={hideAfterPointerLeaves}
    >
      <button
        ref={triggerRef}
        type="button"
        className={
          isWordTrigger
            ? cn(
                'info-tooltip-trigger inline-flex items-baseline gap-1 rounded-sm p-0 cursor-help underline decoration-dotted decoration-(--line-control) underline-offset-4 transition-colors hover:decoration-(--rival) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) focus-visible:ring-0',
                tone === 'caution' ? 'text-caution hover:text-caution' : 'text-inherit hover:text-inherit',
              )
            : `info-tooltip-trigger${label ? ' info-tooltip-trigger-labeled' : ''}${tone === 'caution' ? ' info-tooltip-trigger-caution' : ''}`
        }
        aria-label={isWordTrigger && hasVisibleWord ? undefined : text}
        aria-describedby={isWordTrigger && open ? tooltipId : undefined}
        aria-expanded={open}
        onFocus={show}
        onBlur={hide}
        onPointerDown={() => { wasOpenBeforePointer.current = open && triggerRef.current?.ownerDocument.activeElement === triggerRef.current }}
        onClick={event => {
          // Pointer focus can open the bubble before click fires. Preserve the
          // state from before that focus, so the first touch tap stays open.
          if (event.detail === 0) { if (open) hide(); else show() }
          else if (wasOpenBeforePointer.current) hide()
          else show()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') hide()
        }}
      >
        {isWordTrigger ? (
          hasVisibleWord ? wordContent : null
        ) : (
          <>
            {tone === 'caution'
              ? <AlertTriangle className="info-tooltip-icon" aria-hidden="true" />
              : (
                <svg className="info-tooltip-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.5" />
                  <path d="M8 7v4M8 5.5v0" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
              )}
            {label ? <span aria-hidden="true">{label}</span> : null}
          </>
        )}
      </button>
      {open && createPortal(
        <span
          ref={bubbleRef}
          id={isWordTrigger ? tooltipId : undefined}
          role={isWordTrigger ? 'tooltip' : undefined}
          aria-hidden={isWordTrigger ? undefined : 'true'}
          className="material-tooltip px-3 py-2 text-copy-14 text-secondary"
          style={style}
          onMouseEnter={show}
          onMouseLeave={hideAfterPointerLeaves}
        >
          {text}
        </span>,
        triggerRef.current?.closest('.app-shell-embed') ?? document.body,
      )}
    </span>
  )
}
