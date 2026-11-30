import { describe, it, expect } from 'vitest'
import { formatPercent } from '@canonry/canonry-contracts'
import {
  excludedAnswersFlag,
  formatHour,
  buildPreset,
  parsePreset,
  scheduleLabel,
  formatTimeZoneLabel,
  localTimeZoneLabel,
  siteCitationLabel,
  splitPercentSign,
} from '../src/lib/format-helpers.js'

describe('excludedAnswersFlag', () => {
  it('names answers written without a web search beside a cited rate', () => {
    expect(excludedAnswersFlag({ denominator: 9, excludedNoRetrieval: 1 }, 'cited')).toEqual({
      label: '1 excluded',
      text: '1 excluded. Excluded from the cited rate: 1 answer(s) written without a web search, so this rate leaves it out.',
    })
  })

  it('names both kinds of left-out answer on one cited rate', () => {
    expect(excludedAnswersFlag({ denominator: 8, unchecked: 1, excludedNoRetrieval: 1 }, 'cited')).toEqual({
      label: '1 unchecked, 1 excluded',
      text: '1 unchecked, 1 excluded. 1 of 10 answers had sources that could not be checked; Excluded from the cited rate: 1 answer(s) written without a web search, so this rate leaves them out.',
    })
  })

  it('says nothing when a cited rate left nothing out, and keeps the mention flag unchanged', () => {
    expect(excludedAnswersFlag({ denominator: 9 }, 'cited')).toBeNull()
    expect(excludedAnswersFlag({ denominator: 9, unattributed: 2 }, 'mentioned')).toEqual({
      label: '2 unattributed',
      text: '2 unattributed. 2 of 11 answers could not be tied to one property, so this rate leaves them out.',
    })
  })
})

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

describe('formatHour', () => {
  it('formats midnight', () => {
    expect(formatHour(0)).toBe('12:00 AM')
  })

  it('formats morning hours', () => {
    expect(formatHour(6)).toBe('6:00 AM')
    expect(formatHour(11)).toBe('11:00 AM')
  })

  it('formats noon', () => {
    expect(formatHour(12)).toBe('12:00 PM')
  })

  it('formats afternoon hours', () => {
    expect(formatHour(13)).toBe('1:00 PM')
    expect(formatHour(23)).toBe('11:00 PM')
  })
})

describe('buildPreset', () => {
  it('builds daily preset with hour', () => {
    expect(buildPreset('daily', 9)).toBe('daily@9')
  })

  it('builds twice-daily preset (ignores hour)', () => {
    expect(buildPreset('twice-daily', 6)).toBe('twice-daily')
  })

  it('builds weekly preset with day and hour', () => {
    expect(buildPreset('weekly@mon', 8)).toBe('weekly@mon@8')
  })
})

describe('parsePreset', () => {
  it('parses daily@9', () => {
    expect(parsePreset('daily@9', '')).toEqual({ freq: 'daily', hour: 9, customCron: '' })
  })

  it('parses daily without hour (defaults to 6)', () => {
    expect(parsePreset('daily', '')).toEqual({ freq: 'daily', hour: 6, customCron: '' })
  })

  it('parses twice-daily', () => {
    expect(parsePreset('twice-daily', '')).toEqual({ freq: 'twice-daily', hour: 6, customCron: '' })
  })

  it('parses weekly@mon@10', () => {
    expect(parsePreset('weekly@mon@10', '')).toEqual({ freq: 'weekly@mon', hour: 10, customCron: '' })
  })

  it('parses weekly@fri without hour', () => {
    expect(parsePreset('weekly@fri', '')).toEqual({ freq: 'weekly@fri', hour: 6, customCron: '' })
  })

  it('falls back to custom for null preset', () => {
    expect(parsePreset(null, '0 5 * * *')).toEqual({ freq: 'custom', hour: 6, customCron: '0 5 * * *' })
  })

  it('falls back to custom for unknown preset string', () => {
    expect(parsePreset('bogus', '0 5 * * *')).toEqual({ freq: 'custom', hour: 6, customCron: '0 5 * * *' })
  })
})

describe('scheduleLabel', () => {
  it('returns daily label with formatted hour', () => {
    expect(scheduleLabel('daily@9', '', 'UTC')).toBe('Every day at 9:00 AM · UTC')
  })

  it('returns twice-daily label', () => {
    expect(scheduleLabel('twice-daily', '', 'UTC')).toBe('Twice a day (6am & 6pm) · UTC')
  })

  it('returns weekly label with day name', () => {
    expect(scheduleLabel('weekly@mon@8', '', 'America/New_York')).toBe('Every Monday at 8:00 AM · New York')
  })

  it('returns custom cron when preset is null', () => {
    expect(scheduleLabel(null, '0 5 * * *', 'UTC')).toBe('Custom: 0 5 * * * · UTC')
  })

  it('falls through to raw preset for unrecognized preset', () => {
    expect(scheduleLabel('something-else', '', 'UTC')).toBe('something-else · UTC')
  })
})

describe('formatTimeZoneLabel', () => {
  it('combines zone and abbreviation', () => {
    expect(formatTimeZoneLabel('America/New_York', 'EDT')).toBe('America/New_York · EDT')
  })

  it('falls back to the zone alone when the abbreviation is missing', () => {
    expect(formatTimeZoneLabel('America/New_York', undefined)).toBe('America/New_York')
  })

  it('does not duplicate when the abbreviation equals the zone', () => {
    expect(formatTimeZoneLabel('UTC', 'UTC')).toBe('UTC')
  })
})

describe('localTimeZoneLabel', () => {
  it('resolves a non-empty timezone label from the runtime', () => {
    const label = localTimeZoneLabel()
    expect(typeof label).toBe('string')
    expect(label.length).toBeGreaterThan(0)
  })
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
