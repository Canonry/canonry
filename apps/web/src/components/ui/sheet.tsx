import * as React from 'react'

import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'

import { cn } from '../../lib/utils.js'

const Sheet = Dialog.Root
const SheetPortal = Dialog.Portal

const SheetOverlay = React.forwardRef<
  React.ElementRef<typeof Dialog.Overlay>,
  React.ComponentPropsWithoutRef<typeof Dialog.Overlay>
>(({ className, ...props }, ref) => (
  <Dialog.Overlay
    ref={ref}
    className={cn('fixed inset-0 z-50 bg-overlay-scrim/70 backdrop-blur-sm', className)}
    {...props}
  />
))
SheetOverlay.displayName = Dialog.Overlay.displayName

const MIN_WIDTH = 400
const MAX_WIDTH = 1200
const DEFAULT_WIDTH = 680
const BESIDE_WIDTH = 480

type SheetVariant = 'default' | 'read' | 'beside'

interface SheetContentProps extends React.ComponentPropsWithoutRef<typeof Dialog.Content> {
  variant?: SheetVariant
  defaultWidth?: number
  hideOverlay?: boolean
}

const SheetContent = React.forwardRef<
  React.ElementRef<typeof Dialog.Content>,
  SheetContentProps
>(({ className, children, variant = 'default', defaultWidth, hideOverlay, onOpenAutoFocus, onCloseAutoFocus, ...props }, ref) => {
  const opener = React.useRef<Element | null>(null)
  const initialWidth = defaultWidth ?? (variant === 'beside' ? BESIDE_WIDTH : DEFAULT_WIDTH)
  const [width, setWidth] = React.useState(initialWidth)
  const isBeside = variant === 'beside'
  const showOverlay = !(hideOverlay ?? isBeside)
  const isDragging = React.useRef(false)
  const startX = React.useRef(0)
  const startWidth = React.useRef(0)

  const onPointerDown = React.useCallback((e: React.PointerEvent) => {
    isDragging.current = true
    startX.current = e.clientX
    startWidth.current = width
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
    e.preventDefault()
  }, [width])

  const onPointerMove = React.useCallback((e: React.PointerEvent) => {
    if (!isDragging.current) return
    const delta = startX.current - e.clientX
    const next = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth.current + delta))
    setWidth(next)
  }, [])

  const onPointerUp = React.useCallback(() => {
    isDragging.current = false
  }, [])

  return (
    <SheetPortal>
      {showOverlay ? <SheetOverlay /> : null}
      <Dialog.Content
        ref={ref}
        className={cn(
          'material-modal fixed z-50 flex flex-col px-5 py-4 overflow-hidden',
          'max-md:inset-x-0 max-md:bottom-0 max-md:top-auto max-md:max-h-[88vh] max-md:rounded-b-none',
          'md:inset-y-0 md:right-0 md:h-full md:rounded-none',
          isBeside && 'sheet beside',
          className,
        )}
        style={{ width: `min(${width}px, 100vw)` }}
        {...props}
        onOpenAutoFocus={event => {
          opener.current = document.activeElement
          onOpenAutoFocus?.(event)
        }}
        // Radix gives the focus back to its own trigger. A page opens these from state, so there is none, and the focus would be lost.
        onCloseAutoFocus={event => {
          onCloseAutoFocus?.(event)
          if (event.defaultPrevented || !(opener.current instanceof HTMLElement) || !opener.current.isConnected) return
          event.preventDefault()
          opener.current.focus()
        }}
      >
        {/* Resize handle */}
        <div
          className="absolute inset-y-0 left-0 w-1.5 cursor-col-resize hover:bg-mono-700/50 active:bg-mono-600/50 transition-colors max-md:hidden"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        />
        {children}
        <Dialog.Close className="absolute right-4 top-4 inline-flex size-8 items-center justify-center rounded-md text-muted transition hover:bg-bg-elevated hover:text-heading focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400">
          <X className="size-4" />
          <span className="sr-only">Close</span>
        </Dialog.Close>
      </Dialog.Content>
    </SheetPortal>
  )
})
SheetContent.displayName = Dialog.Content.displayName

const SheetHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('flex flex-col gap-1.5 pr-10', className)} {...props} />
)

const SheetTitle = React.forwardRef<
  React.ElementRef<typeof Dialog.Title>,
  React.ComponentPropsWithoutRef<typeof Dialog.Title>
>(({ className, ...props }, ref) => (
  <Dialog.Title ref={ref} className={cn('text-heading-20 text-primary', className)} {...props} />
))
SheetTitle.displayName = Dialog.Title.displayName

const SheetDescription = React.forwardRef<
  React.ElementRef<typeof Dialog.Description>,
  React.ComponentPropsWithoutRef<typeof Dialog.Description>
>(({ className, ...props }, ref) => (
  <Dialog.Description ref={ref} className={cn('text-copy-14 text-secondary', className)} {...props} />
))
SheetDescription.displayName = Dialog.Description.displayName

export {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetPortal,
  SheetTitle,
}
