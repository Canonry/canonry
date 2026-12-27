import { useState } from 'react'
import { isEmbed } from '../../api.js'
import { buildCsv, downloadCsvFile, safeFileSlug } from '../../lib/csv.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { ActionMenu } from '../shared/ActionMenu.js'
import { Button } from '../ui/button.js'
import type { ReportColumn } from './GscReportTable.js'

const storageKey = (list: string) => `canonry:columns:${list}`

/** The extra columns someone picked for one list. An embed's storage belongs to the site around it. */
function readPicked(list: string): string[] {
  if (isEmbed()) return []
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(storageKey(list)) ?? '[]')
    return Array.isArray(saved) ? saved.filter(key => typeof key === 'string') : []
  } catch {
    return []
  }
}

/**
 * The columns of one list. It opens on the few that answer the page's question, the rest stand behind the
 * Columns menu, and this browser remembers the choice.
 */
export function useReportColumns<Row>(list: string, columns: readonly ReportColumn<Row>[]) {
  const [picked, setPicked] = useState<readonly string[]>(() => readPicked(list))
  const extra = columns.filter(column => column.more)
  function pick(next: readonly string[]) {
    setPicked(next)
    if (isEmbed()) return
    try {
      if (next.length) window.localStorage.setItem(storageKey(list), JSON.stringify(next))
      else window.localStorage.removeItem(storageKey(list))
    } catch {
      // Private windows can refuse storage. The choice then lasts as long as the page.
    }
  }
  return {
    shown: columns.filter(column => !column.more || picked.includes(column.key)),
    extra,
    picked: extra.filter(column => picked.includes(column.key)).map(column => column.key),
    pick,
  }
}

/** Turns a list's extra columns on and off, all at once or one by one. */
export function ColumnsMenu<Row>({ columns: { extra, picked, pick, shown }, align = 'right' }: {
  columns: ReturnType<typeof useReportColumns<Row>>
  align?: 'left' | 'right'
}) {
  if (extra.length === 0) return null
  const all = picked.length === extra.length
  return (
    <ActionMenu
      align={align}
      menuLabel="Columns"
      label={<>Columns <span className="font-normal tabular-nums text-secondary">{shown.length} of {shown.length - picked.length + extra.length}</span></>}
      items={[
        ...extra.map(column => ({
          key: column.key, label: column.label, selected: picked.includes(column.key), toggle: true, keepOpen: true, section: 'Also show',
          onSelect: () => pick(picked.includes(column.key) ? picked.filter(key => key !== column.key) : [...picked, column.key]),
        })),
        {
          key: ' all', label: all ? 'Back to the simple view' : 'Show every column', section: '', keepOpen: true,
          onSelect: () => pick(all ? [] : extra.map(column => column.key)),
        },
      ]}
    />
  )
}

/**
 * Saves a list as a CSV file with every column, also the ones that are not on screen. It holds the rows the
 * filters leave. A list that the server hands out in parts reads the rest first, and says when the file stops short.
 */
export function ExportRows<Row>({ project, name, columns, rows, load }: {
  project: string
  /** What the file holds, for its name: "missing-pages". */
  name: string
  columns: readonly ReportColumn<Row>[]
  rows: readonly Row[]
  load?: () => Promise<{ rows: readonly Row[]; total: number }>
}) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; failed?: boolean } | null>(null)
  async function save() {
    setBusy(true)
    setNote(null)
    try {
      const read = load ? await load() : { rows, total: rows.length }
      downloadCsvFile(`${safeFileSlug(project)}-${name}-${new Date().toISOString().slice(0, 10)}.csv`, buildCsv(
        columns.map(column => column.label),
        read.rows.map(row => columns.map(column => (column.csv ?? column.value)(row))),
      ))
      if (read.rows.length < read.total) {
        setNote({ text: `The file holds ${read.rows.length.toLocaleString('en-US')} of ${read.total.toLocaleString('en-US')} rows` })
      }
    } catch (error) {
      setNote({ text: `Could not export. ${extractErrorMessage(error)}`, failed: true })
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button type="button" variant="outline" size="lg" disabled={busy || (rows.length === 0 && !load)} onClick={() => { void save() }}>
        {busy ? 'Exporting…' : 'Export CSV'}
      </Button>
      {note && <p role={note.failed ? 'alert' : 'status'} className={note.failed ? 'text-copy-14 text-negative' : 'text-copy-14 text-secondary'}>{note.text}</p>}
    </>
  )
}
