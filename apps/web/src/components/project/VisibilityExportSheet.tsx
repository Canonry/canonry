import { useEffect, useState, type FormEvent } from 'react'
import {
  getApiV1ProjectsByNameAnalyticsCompetitors,
  getApiV1ProjectsByNameResultsExport,
  getApiV1ProjectsByNameVisibilityReport,
} from '@canonry/canonry-api-client'
import {
  formatPercent,
  formatZonedInstant,
  RatioUnits,
  windowCutoff,
  type QueryClassFilter,
} from '@canonry/canonry-contracts'
import { extractErrorMessage } from '../../lib/extract-error-message.js'

import { heyClient, isEmbed } from '../../api.js'
import { citedRateBase, providerDisplayName } from '../../lib/visibility-trend-helpers.js'
import { SegmentedRadioGroup, type SegmentedRadioOption } from '../shared/SegmentedRadioGroup.js'
import { Field, Fields, Saves, Tick, Ticks } from '../shared/SettingRows.js'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet.js'

export type ExportPeriod = '30d' | '90d' | 'all'

export interface VisibilityExportSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectName: string
  defaultPeriod?: ExportPeriod
  defaultQueryClass?: QueryClassFilter
  queryClassSplit?: boolean
  provider?: string
  model?: string
  location?: string
  marketKey?: string
  scope?: 'project' | 'group' | 'market' | 'property'
  scopeKey?: string
}

const EASTERN_TIME_ZONE = 'America/New_York'

const PERIOD_OPTIONS: ReadonlyArray<{ value: ExportPeriod; label: string }> = [
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
  { value: 'all', label: 'Everything saved' },
]

const CLASS_OPTIONS: readonly SegmentedRadioOption<QueryClassFilter>[] = [
  { value: 'non-brand', label: 'Non-brand' },
  { value: 'branded', label: 'Branded' },
  { value: 'all', label: 'Both' },
]

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ''
  const text = String(value)
  if (/[",\n\r]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`
  }
  return text
}

function buildCsv(headers: readonly string[], rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>): string {
  return [
    headers.map(csvCell).join(','),
    ...rows.map((row) => row.map(csvCell).join(',')),
  ].join('\n')
}

function downloadCsvFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

function safeFileSlug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'project'
}

/**
 * Side panel for exporting AI Visibility checks, competitors, and saved answers as CSV files.
 */
export function VisibilityExportSheet({
  open,
  onOpenChange,
  projectName,
  defaultPeriod = '90d',
  defaultQueryClass = 'non-brand',
  queryClassSplit = true,
  provider,
  model,
  location,
  marketKey,
  scope = 'project',
  scopeKey,
}: VisibilityExportSheetProps) {
  const [period, setPeriod] = useState<ExportPeriod>(defaultPeriod)
  const [queryClass, setQueryClass] = useState<QueryClassFilter>(
    queryClassSplit ? defaultQueryClass : 'all',
  )
  const [includeChecks, setIncludeChecks] = useState(true)
  const [includeCompetitors, setIncludeCompetitors] = useState(true)
  const [includeAnswers, setIncludeAnswers] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setPeriod(defaultPeriod)
    setQueryClass(queryClassSplit ? defaultQueryClass : 'all')
    setError(null)
  }, [open, defaultPeriod, defaultQueryClass, queryClassSplit])

  if (isEmbed()) return null

  async function handleDownload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!includeChecks && !includeCompetitors && !includeAnswers) return
    setDownloading(true)
    setError(null)

    const sinceIso = period === 'all' ? undefined : windowCutoff(period) ?? undefined
    const slug = safeFileSlug(projectName)
    const engineLabel = provider ? providerDisplayName(provider) : 'All engines'

    try {
      if (includeChecks) {
        const { data: report } = await getApiV1ProjectsByNameVisibilityReport({
          client: heyClient,
          path: { name: projectName },
          query: {
            mode: scope === 'project' ? 'auto' : 'advanced',
            scope,
            ...(scope !== 'project' && scopeKey ? { scopeKey } : {}),
            ...(marketKey ? { marketKey } : {}),
            queryClass,
            ...(provider ? { provider } : {}),
            ...(model ? { model } : {}),
            ...(location ? { location } : {}),
            ...(sinceIso ? { from: sinceIso } : {}),
            limit: 12,
          },
          throwOnError: true,
        })

        const populations = report.populations.filter(
          (pop) => pop.trend.length > 0 || (queryClass !== 'all' && pop.queryClass === queryClass),
        )
        const shareByClassAndRun = new Map<string, number | null>()

        await Promise.all(
          populations.map(async (pop) => {
            if (pop.queryClass === 'unknown') return
            try {
              const { data: landscape } = await getApiV1ProjectsByNameAnalyticsCompetitors({
                client: heyClient,
                path: { name: projectName },
                query: {
                  window: period,
                  queryClass: pop.queryClass,
                  ...(provider ? { provider } : {}),
                  ...(model && provider ? { model } : {}),
                  ...(location && location !== 'none' ? { location } : {}),
                  ...(marketKey ? { groupKey: marketKey } : {}),
                },
                throwOnError: true,
              })
              for (const point of landscape.trend?.points ?? []) {
                const you = point.brands[0]
                shareByClassAndRun.set(`${pop.queryClass}:${point.runId}`, you?.shareOfVoice ?? null)
              }
            } catch {
              // Share of voice is optional when no competitors are tracked or scope is ineligible.
            }
          }),
        )

        const checkRows: Array<Array<string | number | null>> = []
        for (const pop of populations) {
          for (const point of pop.trend) {
            const mentionRate = point.mentionCoverage.rate === null
              ? 'Not measured'
              : formatPercent(point.mentionCoverage.rate, RatioUnits.fraction)
            const citationRate = point.citationCoverage.rate === null
              ? 'Not measured'
              : formatPercent(point.citationCoverage.rate, RatioUnits.fraction)
            const sov = shareByClassAndRun.get(`${pop.queryClass}:${point.runId}`)
            checkRows.push([
              formatZonedInstant(point.createdAt, EASTERN_TIME_ZONE) ?? point.createdAt,
              pop.queryClass,
              engineLabel,
              point.answerCount,
              point.mentionCoverage.numerator ?? '',
              mentionRate,
              point.citationCoverage.numerator ?? '',
              citationRate,
              sov !== null && sov !== undefined ? formatPercent(sov, RatioUnits.percent) : '',
            ])
          }
        }

        const checksCsv = buildCsv(
          ['Date (ET)', 'Query class', 'Engine', 'Answers', 'Mentioned', 'Mentioned rate', 'Cited', 'Cited rate', 'Share of voice'],
          checkRows,
        )
        downloadCsvFile(`${slug}-checks-${period}.csv`, checksCsv)
      }

      if (includeCompetitors) {
        const classesToFetch: Array<'non-brand' | 'branded' | 'all'> =
          queryClass === 'all' && queryClassSplit
            ? ['non-brand', 'branded']
            : [queryClass]

        const competitorRows: Array<Array<string | number | null>> = []
        for (const cls of classesToFetch) {
          const { data: landscape } = await getApiV1ProjectsByNameAnalyticsCompetitors({
            client: heyClient,
            path: { name: projectName },
            query: {
              window: period,
              queryClass: cls,
              ...(provider ? { provider } : {}),
              ...(model && provider ? { model } : {}),
              ...(location && location !== 'none' ? { location } : {}),
              ...(marketKey ? { groupKey: marketKey } : {}),
            },
            throwOnError: true,
          })
          const rows = [
            { ...landscape.project, isYou: true },
            ...landscape.pinned.map(r => ({ ...r, isYou: false })),
          ]
          for (const row of rows) {
            const mentionRate = row.answeredResults > 0
              ? formatPercent(row.mentionCount / row.answeredResults, RatioUnits.fraction)
              : ''
            const citedBase = citedRateBase(landscape.evidence)
            const citationRate = citedBase > 0
              ? formatPercent(row.citationCount / citedBase, RatioUnits.fraction)
              : 'Not measured'
            competitorRows.push([
              cls,
              row.label,
              row.domain,
              row.isYou ? 'You' : 'Tracked competitor',
              `${row.mentionCount} of ${row.answeredResults}`,
              mentionRate,
              `${row.citationCount} of ${citedBase}`,
              citationRate,
              row.shareOfVoice !== null ? formatPercent(row.shareOfVoice, RatioUnits.percent) : '',
            ])
          }
        }

        const competitorsCsv = buildCsv(
          ['Query class', 'Brand', 'Domain', 'Role', 'Mentioned', 'Mentioned rate', 'Cited', 'Cited rate', 'Share of voice'],
          competitorRows,
        )
        downloadCsvFile(`${slug}-competitors-${period}.csv`, competitorsCsv)
      }

      if (includeAnswers) {
        const { data: answersCsv } = await getApiV1ProjectsByNameResultsExport({
          client: heyClient,
          path: { name: projectName },
          query: {
            format: 'csv',
            ...(sinceIso ? { since: sinceIso } : {}),
            ...(queryClass !== 'all' ? { queryClass } : {}),
          },
          parseAs: 'text',
          throwOnError: true,
        })
        const content = typeof answersCsv === 'string' ? answersCsv : JSON.stringify(answersCsv)
        downloadCsvFile(`${slug}-answers-${queryClass}-${period}.csv`, content)
      }

      onOpenChange(false)
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setDownloading(false)
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent aria-label="Export">
        <SheetHeader>
          <SheetTitle>Export</SheetTitle>
          <SheetDescription>
            This page’s numbers and answers, for a report or a spreadsheet
          </SheetDescription>
        </SheetHeader>

        <form onSubmit={(event) => { void handleDownload(event) }} className="mt-6 flex flex-1 flex-col gap-6 overflow-y-auto pr-1">
          <Fields one>
            <Field label="Period">
              <select
                aria-label="Period"
                value={period}
                onChange={(event) => setPeriod(event.target.value as ExportPeriod)}
              >
                {PERIOD_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>

            {queryClassSplit ? (
              <div className="grid gap-1.5">
                <span className="text-copy-15-strong text-primary">Queries</span>
                <SegmentedRadioGroup
                  label="Queries"
                  options={CLASS_OPTIONS}
                  value={queryClass}
                  onChange={setQueryClass}
                />
              </div>
            ) : null}

            <div className="grid gap-2">
              <span className="text-copy-15-strong text-primary">Include</span>
              <Ticks rows label="Include in export">
                <Tick
                  label="Mentioned and cited at each check"
                  checked={includeChecks}
                  onChange={setIncludeChecks}
                />
                <Tick
                  label="Competitors"
                  checked={includeCompetitors}
                  onChange={setIncludeCompetitors}
                />
                <Tick
                  label="Every saved answer, with its sources"
                  checked={includeAnswers}
                  onChange={setIncludeAnswers}
                />
              </Ticks>
            </div>

            <div className="grid gap-1">
              <span className="text-copy-15-strong text-primary">File</span>
              <p className="text-copy-14 text-secondary">CSV files</p>
            </div>
          </Fields>

          <Saves
            primaryLabel={downloading ? 'Downloading…' : 'Download'}
            primaryType="submit"
            saving={downloading}
            disabled={!includeChecks && !includeCompetitors && !includeAnswers}
            onCancel={() => onOpenChange(false)}
            status={error}
            statusTone="negative"
            className="mt-auto pt-2"
          />
        </form>
      </SheetContent>
    </Sheet>
  )
}
