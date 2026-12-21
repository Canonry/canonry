import {
  isValidElement,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type DragEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react'

import {
  menuOf,
  readMenuOrder,
  resetMenuOrder,
  subscribeMenuOrder,
  writeMenuOrder,
  type SavedMenuOrder,
} from '../../lib/menu-order.js'
import { cn } from '../../lib/utils.js'
import { Button } from '../ui/button.js'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet.js'

type MenuGroup = 'main' | 'more'

export interface EditMenuItem {
  key: string
  label: string
  icon: ReactNode | ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>
}

export interface EditMenuPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  availableItems: readonly EditMenuItem[]
  returnFocusTo?: RefObject<HTMLElement | null>
}

interface DropTarget {
  group: MenuGroup
  index: number
}

function renderItemIcon(icon: EditMenuItem['icon']): ReactNode {
  if (isValidElement(icon) || typeof icon !== 'function') return icon
  const Icon = icon
  return <Icon className="size-[18px]" aria-hidden="true" />
}

export function EditMenuPanel({
  open,
  onOpenChange,
  availableItems,
  returnFocusTo,
}: EditMenuPanelProps) {
  const [savedOrder, setSavedOrder] = useState<SavedMenuOrder | null>(() => readMenuOrder())
  const [draggingKey, setDraggingKey] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const doneRef = useRef<HTMLButtonElement>(null)
  const buttonRefs = useRef(new Map<string, HTMLButtonElement>())

  useEffect(() => {
    setSavedOrder(readMenuOrder())
    return subscribeMenuOrder(() => setSavedOrder(readMenuOrder()))
  }, [])

  const configurableItems = useMemo(
    () => availableItems.filter(item => item.key !== 'settings'),
    [availableItems],
  )
  const itemByKey = useMemo(
    () => new Map(configurableItems.map(item => [item.key, item])),
    [configurableItems],
  )
  const availableKeys = useMemo(
    () => configurableItems.map(item => item.key),
    [configurableItems],
  )

  const resolved = useMemo(
    () => menuOf(availableKeys, savedOrder),
    [availableKeys, savedOrder],
  )

  const focusControl = (key: string, preferred: 'up' | 'down') => {
    requestAnimationFrame(() => {
      const first = buttonRefs.current.get(`${key}:${preferred}`)
      const fallback = buttonRefs.current.get(`${key}:${preferred === 'up' ? 'down' : 'up'}`)
      const target =
        first && !first.disabled
          ? first
          : fallback && !fallback.disabled
            ? fallback
            : doneRef.current
      target?.focus()
    })
  }

  const commitOrder = (nextMain: string[], nextMore: string[]) => {
    const scrollTop = scrollRef.current?.scrollTop
    writeMenuOrder({ main: nextMain, more: nextMore })
    setSavedOrder({ main: nextMain, more: nextMore })
    if (scrollTop !== undefined) {
      requestAnimationFrame(() => {
        if (scrollRef.current) scrollRef.current.scrollTop = scrollTop
      })
    }
  }

  const moveStep = (group: MenuGroup, index: number, direction: 'up' | 'down') => {
    const key = group === 'main' ? resolved.main[index] : resolved.more[index]
    if (!key) return
    const nextMain = [...resolved.main]
    const nextMore = [...resolved.more]

    if (direction === 'up') {
      if (group === 'main') {
        if (index === 0) return
        ;[nextMain[index - 1], nextMain[index]] = [nextMain[index]!, nextMain[index - 1]!]
      } else if (index === 0) {
        nextMore.shift()
        nextMain.push(key)
      } else {
        ;[nextMore[index - 1], nextMore[index]] = [nextMore[index]!, nextMore[index - 1]!]
      }
    } else if (group === 'main') {
      if (index === nextMain.length - 1) {
        nextMain.pop()
        nextMore.unshift(key)
      } else {
        ;[nextMain[index], nextMain[index + 1]] = [nextMain[index + 1]!, nextMain[index]!]
      }
    } else {
      if (index >= nextMore.length - 1) return
      ;[nextMore[index], nextMore[index + 1]] = [nextMore[index + 1]!, nextMore[index]!]
    }

    commitOrder(nextMain, nextMore)
    focusControl(key, direction)
  }

  const moveBetweenGroups = (group: MenuGroup, index: number) => {
    const nextMain = [...resolved.main]
    const nextMore = [...resolved.more]
    let key: string | undefined
    if (group === 'main') {
      key = nextMain.splice(index, 1)[0]
      if (!key) return
      nextMore.unshift(key)
    } else {
      key = nextMore.splice(index, 1)[0]
      if (!key) return
      nextMain.push(key)
    }
    commitOrder(nextMain, nextMore)
    focusControl(key, group === 'main' ? 'up' : 'down')
  }

  const applyDrop = (sourceKey: string, targetGroup: MenuGroup, targetIndex: number) => {
    const fromMainIndex = resolved.main.indexOf(sourceKey)
    const fromMoreIndex = resolved.more.indexOf(sourceKey)
    if (fromMainIndex === -1 && fromMoreIndex === -1) return

    const nextMain = [...resolved.main]
    const nextMore = [...resolved.more]
    let insertAt = targetIndex

    if (fromMainIndex !== -1) {
      nextMain.splice(fromMainIndex, 1)
      if (targetGroup === 'main' && fromMainIndex < insertAt) insertAt -= 1
    } else {
      nextMore.splice(fromMoreIndex, 1)
      if (targetGroup === 'more' && fromMoreIndex < insertAt) insertAt -= 1
    }

    if (targetGroup === 'main') {
      const clamped = Math.max(0, Math.min(insertAt, nextMain.length))
      nextMain.splice(clamped, 0, sourceKey)
    } else {
      const clamped = Math.max(0, Math.min(insertAt, nextMore.length))
      nextMore.splice(clamped, 0, sourceKey)
    }

    commitOrder(nextMain, nextMore)
    focusControl(sourceKey, 'up')
  }

  const handleRowDragOver = (event: DragEvent<HTMLLIElement>, group: MenuGroup, index: number) => {
    if (!draggingKey) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const rect = event.currentTarget.getBoundingClientRect()
    const after = event.clientY > rect.top + rect.height / 2
    setDropTarget({ group, index: after ? index + 1 : index })
  }

  const handleDrop = (event: DragEvent<HTMLElement>, fallbackGroup: MenuGroup, fallbackIndex: number) => {
    event.preventDefault()
    const sourceKey = draggingKey ?? event.dataTransfer.getData('text/plain')
    const target = dropTarget ?? { group: fallbackGroup, index: fallbackIndex }
    setDraggingKey(null)
    setDropTarget(null)
    if (sourceKey) applyDrop(sourceKey, target.group, target.index)
  }

  const renderGroup = (group: MenuGroup, heading: string, keys: readonly string[]) => (
    <section aria-label={heading}>
      <h3 className="mb-2 text-label-13 font-medium text-secondary">{heading}</h3>
      <ul
        aria-label={heading}
        className="flex flex-col"
        onDragOver={event => {
          if (!draggingKey) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
          if (keys.length === 0) setDropTarget({ group, index: 0 })
        }}
        onDrop={event => handleDrop(event, group, keys.length)}
      >
        {keys.length === 0 ? (
          <li
            className={cn(
              'flex min-h-12 items-center justify-center rounded-lg border border-dashed border-(--line-control) px-3 text-copy-14 text-secondary',
              dropTarget?.group === group && 'border-(--you)',
            )}
          >
            Drop a page here
          </li>
        ) : (
          keys.map((key, index) => {
            const item = itemByKey.get(key)
            if (!item) return null
            const isFirstOverall = group === 'main' && index === 0
            const isLastOverall =
              (group === 'more' && index === resolved.more.length - 1) ||
              (group === 'main' && resolved.more.length === 0 && index === resolved.main.length - 1)
            const showLineBefore = dropTarget?.group === group && dropTarget.index === index
            const showLineAfter =
              dropTarget?.group === group && index === keys.length - 1 && dropTarget.index === keys.length

            return (
              <li
                key={key}
                draggable
                onDragStart={event => {
                  setDraggingKey(key)
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', key)
                }}
                onDragOver={event => handleRowDragOver(event, group, index)}
                onDragEnd={() => {
                  setDraggingKey(null)
                  setDropTarget(null)
                }}
                className={cn(
                  'relative flex min-h-12 items-center gap-3 rounded-lg px-2 transition-colors hover:bg-(--picked)',
                  draggingKey === key && 'opacity-40',
                )}
              >
                {showLineBefore && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-1 top-0 h-0.5 rounded-full bg-(--you)"
                  />
                )}
                {showLineAfter && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-1 bottom-0 h-0.5 rounded-full bg-(--you)"
                  />
                )}
                <GripVertical className="size-4 shrink-0 cursor-grab text-secondary" aria-hidden="true" />
                <span className="inline-flex size-[18px] shrink-0 items-center justify-center text-secondary" aria-hidden="true">
                  {renderItemIcon(item.icon)}
                </span>
                <span className="min-w-0 flex-1 truncate text-copy-15-strong text-primary">
                  {item.label}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => moveBetweenGroups(group, index)}
                    aria-label={
                      group === 'main'
                        ? `Move ${item.label} to More reports`
                        : `Move ${item.label} to In the menu`
                    }
                    className="inline-flex h-9 items-center rounded-md px-2 text-label-13 text-secondary transition-colors hover:bg-bg hover:text-primary focus-visible:outline-2 focus-visible:outline-(--you)"
                  >
                    {group === 'main' ? 'Move to More' : 'Move to menu'}
                  </button>
                  <button
                    ref={node => {
                      const mapKey = `${key}:up`
                      if (node) buttonRefs.current.set(mapKey, node)
                      else buttonRefs.current.delete(mapKey)
                    }}
                    type="button"
                    disabled={isFirstOverall}
                    aria-label={`Move ${item.label} up`}
                    title="Move up"
                    onClick={() => moveStep(group, index, 'up')}
                    className="inline-flex size-9 items-center justify-center rounded-md text-secondary transition-colors hover:bg-bg hover:text-primary focus-visible:outline-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-30"
                  >
                    <ArrowUp className="size-4" aria-hidden="true" />
                  </button>
                  <button
                    ref={node => {
                      const mapKey = `${key}:down`
                      if (node) buttonRefs.current.set(mapKey, node)
                      else buttonRefs.current.delete(mapKey)
                    }}
                    type="button"
                    disabled={isLastOverall}
                    aria-label={`Move ${item.label} down`}
                    title="Move down"
                    onClick={() => moveStep(group, index, 'down')}
                    className="inline-flex size-9 items-center justify-center rounded-md text-secondary transition-colors hover:bg-bg hover:text-primary focus-visible:outline-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-30"
                  >
                    <ArrowDown className="size-4" aria-hidden="true" />
                  </button>
                </div>
              </li>
            )
          })
        )}
      </ul>
    </section>
  )

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className="sheet p-0"
        onCloseAutoFocus={event => {
          if (returnFocusTo?.current?.isConnected) {
            event.preventDefault()
            returnFocusTo.current.focus()
          }
        }}
      >
        <SheetHeader className="border-b border-(--line-row) px-6 py-4 pr-12">
          <SheetTitle className="text-heading-18 text-primary">Edit menu</SheetTitle>
          <SheetDescription className="text-copy-14 text-secondary">
            These changes apply in this browser and do not affect other people.
          </SheetDescription>
        </SheetHeader>

        <div ref={scrollRef} className="min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {renderGroup('main', 'In the menu', resolved.main)}
          <div role="separator" className="border-t border-(--line-row)" />
          {renderGroup('more', 'Under More reports', resolved.more)}
        </div>

        <footer className="flex shrink-0 items-center gap-3 border-t border-(--line-row) px-6 py-4">
          <Button
            ref={doneRef}
            type="button"
            variant="default"
            onClick={() => onOpenChange(false)}
            className="h-10 rounded-lg px-4 text-copy-15-strong"
          >
            Done
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={savedOrder === null}
            onClick={() => {
              resetMenuOrder()
              setSavedOrder(null)
            }}
            className="h-10 rounded-lg border-(--line-control) px-4 text-copy-15-strong"
          >
            Reset to default
          </Button>
        </footer>
      </SheetContent>
    </Sheet>
  )
}
