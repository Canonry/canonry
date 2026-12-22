import { describe, it, expect } from 'vitest'
import { formatPercent } from '@canonry/canonry-contracts'
import {
  excludedAnswersFlag,
  buildPreset,
  parsePreset,
  scheduleLabel,
  scheduleTimingLabel,
  formatTimeZoneLabel,
  splitPercentSign,
} from '../src/lib/format-helpers.js'
import { siteCitationLabel } from '../src/lib/project-evidence.js'

describe('siteCitationLabel', () => {
  it('names the domain and "any page" for every state of the site-wide flag', () => {
    expect(siteCitationLabel('example.com', 'cited')).toBe('example.com cited (any page)')
    expect(siteCitationLabel('example.com', 'emerging')).toBe('example.com newly cited (any page)')
    expect(siteCitationLabel('example.com', 'lost')).toBe('example.com citation lost (any page)')
    expect(siteCitationLabel('example.com', 'not-cited')).toBe('example.com not cited (any page)')
    expect(siteCitationLabel('example.com', 'pending')).toBe('Pending')
  })

  it('reads the domain as stored: a full URL, mixed case and www all name the same host', () => {
    expect(siteCitationLabel('https://WWW.Example.com/', 'cited')).toBe('example.com cited (any page)')
  })
})

describe('splitPercentSign', () => {
  it('sets the sign of a formatted percent apart without reformatting the figure', () => {
    expect(splitPercentSign('66.7%')).toEqual({ figure: '66.7', sign: '%' })
    expect(splitPercentSign(formatPercent(1))).toEqual({ figure: '100', sign: '%' })
    expect(splitPercentSign(formatPercent(0.0004))).toEqual({ figure: '<0.1', sign: '%' })
    expect(splitPercentSign(formatPercent(0.9996))).toEqual({ figure: '>99.9', sign: '%' })
  })

  it('returns a label or a count whole, with no sign to add', () => {
    expect(splitPercentSign('No data')).toEqual({ figure: 'No data', sign: '' })
    expect(splitPercentSign('3')).toEqual({ figure: '3', sign: '' })
    expect(splitPercentSign(formatPercent(null))).toEqual({ figure: '—', sign: '' })
  })
})

it('keeps the selected cadence, weekday and hour when editing a schedule', () => {
  for (const [freq, hour, stored] of [
    ['daily', 0, 'daily@0'],
    ['twice-daily', 6, 'twice-daily'],
    ['weekly@mon', 13, 'weekly@mon@13'],
  ] as const) {
    const preset = buildPreset(freq, hour)
    expect(preset).toBe(stored)
    expect(parsePreset(preset, '')).toEqual({ freq, hour, customCron: '' })
  }
  expect(parsePreset('daily', '').hour).toBe(6)
  expect(parsePreset('weekly@fri', '')).toEqual({ freq: 'weekly@fri', hour: 6, customCron: '' })
  for (const preset of [null, 'bogus']) {
    expect(parsePreset(preset, '0 5 * * *')).toEqual({ freq: 'custom', hour: 6, customCron: '0 5 * * *' })
  }
})

it('labels midnight, noon and afternoon runs in the schedule timezone', () => {
  expect(scheduleLabel('daily@0', '', 'UTC')).toBe('Every day at 12:00 AM · UTC')
  expect(scheduleLabel('daily@12', '', 'UTC')).toBe('Every day at 12:00 PM · UTC')
  expect(scheduleLabel('twice-daily', '', 'UTC')).toBe('Twice a day (6am & 6pm) · UTC')
  expect(scheduleLabel('weekly@mon@13', '', 'America/New_York')).toBe('Every Monday at 1:00 PM · New York')
  expect(scheduleLabel(null, '0 5 * * *', 'UTC')).toBe('Custom: 0 5 * * * · UTC')
  expect(scheduleLabel('something-else', '', 'UTC')).toBe('something-else · UTC')

  // A repeat in whole days names its weekday when weekly; any other count needs its first day.
  const every = (everyDays: number, time = '15:40', timezone = 'America/New_York') =>
    scheduleTimingLabel({ recurrence: { everyDays, startDate: '2026-12-28', time }, preset: null, cronExpr: '', timezone })
  expect(every(7)).toBe('Every Monday at 3:40 PM · New York')
  expect(every(1, '00:05', 'UTC')).toBe('Every day at 12:05 AM · UTC')
  expect(every(14)).toBe('Every 14 days starting Dec 28, 2026 at 3:40 PM · New York')
  expect(scheduleTimingLabel({ recurrence: null, preset: 'weekly@fri', cronExpr: '0 6 * * 5', timezone: 'UTC' })).toBe('Every Friday at 6:00 AM · UTC')
})

it('adds a timezone abbreviation only when it supplies additional information', () => {
  expect(formatTimeZoneLabel('America/New_York', 'EDT')).toBe('America/New_York · EDT')
  expect(formatTimeZoneLabel('America/New_York', undefined)).toBe('America/New_York')
  expect(formatTimeZoneLabel('UTC', 'UTC')).toBe('UTC')
})

describe('excludedAnswersFlag', () => {
  it('names a citation rate\'s source-less answers beside its partly saved ones, each under its own word', () => {
    // 3 of 6 checked: one partly saved, two from an engine with no sources.
    expect(excludedAnswersFlag({ denominator: 6, unchecked: 1, citationNotMeasured: 2 }, 'cited')).toEqual({
      label: '1 unchecked, 2 not measured',
      text: '1 unchecked, 2 not measured. 1 of 9 answers had sources that could not be checked; 2 of 9 answers came from engines that return no sources, so this rate leaves them out.',
    })
    expect(excludedAnswersFlag({ denominator: 4, citationNotMeasured: 1 }, 'cited')).toEqual({
      label: '1 not measured',
      text: '1 not measured. 1 of 5 answers came from engines that return no sources, so this rate leaves it out.',
    })
    // A mention rate never shows a citation count.
    expect(excludedAnswersFlag({ denominator: 4, citationNotMeasured: 1 }, 'mentioned')).toBeNull()
  })
})
