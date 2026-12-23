import { schedulableRunKindSchema } from '@canonry/canonry-contracts'
import type { CliCommandSpec } from '../cli-dispatch.js'
import { getBoolean, getString, getStringArray, multiStringOption, positiveIntegerFlag, requireProject, stringOption, unknownSubcommand } from '../cli-command-helpers.js'
import { usageError } from '../cli-error.js'

const scheduleKinds = schedulableRunKindSchema.options.join('|')

export const SCHEDULE_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['schedule', 'list'],
    usage: 'canonry schedule list <project> [--format json|jsonl]',
    run: async input => {
      const { listSchedules } = await import('../commands/schedule.js')
      await listSchedules(requireProject(input, 'schedule.list', 'canonry schedule list <project>'), input.format)
    },
  },
  {
    path: ['schedule', 'preview'],
    usage: 'canonry schedule preview <project> (--preset <preset> | --cron <expr> | --every-days <n> --start-date <YYYY-MM-DD> --at <HH:mm>) [--timezone <tz>] [--format json]',
    help: 'Preview the next occurrence without saving a schedule or starting work. Defaults to UTC when --timezone is omitted.',
    options: { preset: stringOption(), cron: stringOption(), 'every-days': stringOption(), 'start-date': stringOption(), at: stringOption(), timezone: stringOption() },
    run: async input => {
      const { previewSchedule } = await import('../commands/schedule.js')
      const project = requireProject(input, 'schedule.preview', 'canonry schedule preview <project> --preset <preset> [--timezone <tz>]')
      const everyDays = getString(input.values, 'every-days')
      const startDate = getString(input.values, 'start-date')
      const at = getString(input.values, 'at')
      await previewSchedule(project, {
        preset: getString(input.values, 'preset'),
        cron: getString(input.values, 'cron'),
        timezone: getString(input.values, 'timezone'),
        ...([everyDays, startDate, at].some(value => value !== undefined) ? { recurrence: {
          everyDays: positiveIntegerFlag(everyDays ?? '', 'Error: --every-days must be a positive integer'),
          startDate: startDate ?? '', time: at ?? '',
        } } : {}),
      }, input.format)
    },
  },
  {
    path: ['schedule', 'set'],
    usage: `canonry schedule set <project> (--preset <preset> | --cron <expr> | --every-days <n> --start-date <YYYY-MM-DD> --at <HH:mm>) [--create-only | --expected-updated-at <timestamp>] [--kind ${scheduleKinds}] [--source <id>] [--timezone <tz>] [--provider <name>...] [--check-dead-links] [--include-geo] [--no-agent-skills] [--default-checks] [--format json]`,
    help: 'Create or replace a schedule. Use --create-only to refuse a project that already has one of that kind, so nothing is replaced. A new integration schedule takes that job out of data-refresh while enabled. Existing GBP and ChatGPT Ads pairs keep both times. Give exactly one timing (--preset, --cron, or --every-days with --start-date and --at); anything not given is kept from the current schedule. For --kind site-audit, --check-dead-links, --include-geo and --no-agent-skills set what every scheduled scan checks (any of them sets the whole list), and --default-checks resets them. Check flags alone keep the current timing. --expected-updated-at refuses the save if the schedule changed or was removed since that saved time.',
    options: {
      'create-only': { type: 'boolean', default: false },
      preset: stringOption(),
      cron: stringOption(),
      'every-days': stringOption(),
      'start-date': stringOption(),
      at: stringOption(),
      kind: stringOption(),
      source: stringOption(),
      timezone: stringOption(),
      provider: multiStringOption(),
      // Scan checks, for --kind site-audit only. Any of the first three sets the
      // whole list of checks; --default-checks resets it. Without them the
      // schedule keeps the checks it has.
      'check-dead-links': { type: 'boolean', default: false },
      'include-geo': { type: 'boolean', default: false },
      'no-agent-skills': { type: 'boolean', default: false },
      'default-checks': { type: 'boolean', default: false },
      'expected-updated-at': stringOption(),
    },
    run: async (input) => {
      const { setSchedule } = await import('../commands/schedule.js')
      const usage = `canonry schedule set <project> (--preset <preset> | --cron <expr> | --every-days <n> --start-date <YYYY-MM-DD> --at <HH:mm>) [--create-only | --expected-updated-at <timestamp>] [--kind ${scheduleKinds}] [--source <id>] [--timezone <tz>] [--provider <name>...] [--check-dead-links] [--include-geo] [--no-agent-skills] [--default-checks] [--format json]`
      const project = requireProject(input, 'schedule.set', usage)
      const preset = getString(input.values, 'preset')
      const cron = getString(input.values, 'cron')
      const everyDays = getString(input.values, 'every-days')
      const startDate = getString(input.values, 'start-date')
      const at = getString(input.values, 'at')
      const recurrenceFlags = [everyDays, startDate, at].filter(Boolean)
      const kind = getString(input.values, 'kind')
      const createOnly = getBoolean(input.values, 'create-only')
      const expectedUpdatedAt = getString(input.values, 'expected-updated-at')
      if (createOnly && expectedUpdatedAt !== undefined) {
        throw usageError('Error: --create-only cannot be combined with --expected-updated-at', {
          message: 'create-only needs a project without this schedule; expected-updated-at needs a saved one',
          details: { command: 'schedule.set', usage },
        })
      }
      const checkDeadLinks = getBoolean(input.values, 'check-dead-links')
      const includeGeo = getBoolean(input.values, 'include-geo')
      const noAgentSkills = getBoolean(input.values, 'no-agent-skills')
      const defaultChecks = getBoolean(input.values, 'default-checks')
      const setsChecks = checkDeadLinks || includeGeo || noAgentSkills
      if ((setsChecks || defaultChecks) && kind !== 'site-audit') {
        throw usageError('Error: scan check flags need --kind site-audit', {
          message: 'scan check flags are only valid for site-audit schedules',
          details: { command: 'schedule.set', usage, required: ['--kind site-audit'] },
        })
      }
      if (setsChecks && defaultChecks) {
        throw usageError('Error: --default-checks cannot be combined with other check flags', {
          message: 'default-checks resets the checks; it cannot be combined with check flags',
          details: { command: 'schedule.set', usage },
        })
      }
      if (recurrenceFlags.length > 0 && recurrenceFlags.length < 3) {
        throw usageError('Error: --every-days, --start-date, and --at must be used together', {
          message: 'schedule recurrence requires every-days, start-date, and at',
          details: { command: 'schedule.set', usage, required: ['every-days + start-date + at'] },
        })
      }
      const timingCount = Number(Boolean(preset)) + Number(Boolean(cron)) + Number(recurrenceFlags.length === 3)
      // Changing only the checks keeps the schedule's current timing, which a new one does not have.
      const checksOnly = timingCount === 0 && !createOnly && (setsChecks || defaultChecks)
      if (timingCount !== 1 && !checksOnly) {
        throw usageError('Error: exactly one schedule timing is required', {
          message: 'exactly one of schedule preset, cron, or recurrence is required',
          details: { command: 'schedule.set', usage, required: ['preset | cron | recurrence'] },
        })
      }
      await setSchedule(project, {
        createOnly,
        kind,
        sourceId: getString(input.values, 'source'),
        siteAudit: defaultChecks ? null : setsChecks ? { checkDeadLinks, includeGeo, includeAgentSkills: !noAgentSkills } : undefined,
        preset,
        cron,
        everyDays,
        startDate,
        at,
        timezone: getString(input.values, 'timezone'),
        providers: getStringArray(input.values, 'provider'),
        expectedUpdatedAt,
        format: input.format,
      })
    },
  },
  {
    path: ['schedule', 'show'],
    usage: `canonry schedule show <project> [--kind ${scheduleKinds}] [--format json]`,
    options: { kind: stringOption() },
    run: async (input) => {
      const { showSchedule } = await import('../commands/schedule.js')
      const project = requireProject(input, 'schedule.show', 'canonry schedule show <project> [--kind ...]')
      await showSchedule(project, input.format, getString(input.values, 'kind'))
    },
  },
  {
    path: ['schedule', 'enable'],
    usage: `canonry schedule enable <project> [--kind ${scheduleKinds}] [--format json]`,
    options: { kind: stringOption() },
    run: async (input) => {
      const { enableSchedule } = await import('../commands/schedule.js')
      const project = requireProject(input, 'schedule.enable', 'canonry schedule enable <project> [--kind ...]')
      await enableSchedule(project, input.format, getString(input.values, 'kind'))
    },
  },
  {
    path: ['schedule', 'disable'],
    usage: `canonry schedule disable <project> [--kind ${scheduleKinds}] [--format json]`,
    options: { kind: stringOption() },
    run: async (input) => {
      const { disableSchedule } = await import('../commands/schedule.js')
      const project = requireProject(input, 'schedule.disable', 'canonry schedule disable <project> [--kind ...]')
      await disableSchedule(project, input.format, getString(input.values, 'kind'))
    },
  },
  {
    path: ['schedule', 'remove'],
    usage: `canonry schedule remove <project> [--kind ${scheduleKinds}] [--expected-updated-at <timestamp>] [--format json]`,
    options: { kind: stringOption(), 'expected-updated-at': stringOption() },
    run: async (input) => {
      const { removeSchedule } = await import('../commands/schedule.js')
      const project = requireProject(input, 'schedule.remove', 'canonry schedule remove <project> [--kind ...]')
      await removeSchedule(project, input.format, getString(input.values, 'kind'), getString(input.values, 'expected-updated-at'))
    },
  },
  {
    path: ['schedule'],
    usage: 'canonry schedule <list|preview|set|show|enable|disable|remove> <project>',
    run: async (input) => {
      unknownSubcommand(input.positionals[0], {
        command: 'schedule',
        usage: 'canonry schedule <list|preview|set|show|enable|disable|remove> <project>',
        available: ['list', 'preview', 'set', 'show', 'enable', 'disable', 'remove'],
      })
    },
  },
]
