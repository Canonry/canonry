import type { CliCommandSpec } from '../cli-dispatch.js'
import { requireProject, requirePositional, parseIntegerOption, getString } from '../cli-command-helpers.js'
import { usageError } from '../cli-error.js'
import { shellQuote, winnabilityClassSchema } from '@canonry/canonry-contracts'

const SAVED_CONTENT_USAGE = {
  'analysis': 'canonry content analysis <project> <targetRef> [--format json]',
  'saved-brief': 'canonry content saved-brief <project> <targetRef> [--format json]',
} as const

export const CONTENT_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['content', 'dismissals'],
    usage: 'canonry content dismissals <project> [--format json|jsonl]',
    help: 'List persisted addressed content targets, including those hidden from content targets.',
    options: {},
    run: async input => {
      const { listContentDismissals } = await import('../commands/content.js')
      const project = requireProject(input, 'content dismissals', 'canonry content dismissals <project> [--format json|jsonl]')
      await listContentDismissals(project, { format: input.format })
    },
  },
  {
    path: ['content', 'dismiss'],
    usage: 'canonry content dismiss <project> <targetRef> [--addressed-url <url>] [--note <text>] [--format json]',
    help: 'Mark a content target addressed. Restore it with content restore.',
    options: { 'addressed-url': { type: 'string' }, note: { type: 'string' } },
    run: async input => {
      const { dismissContentTarget } = await import('../commands/content.js')
      const usage = 'canonry content dismiss <project> <targetRef> [--addressed-url <url>] [--note <text>] [--format json]'
      const project = requireProject(input, 'content dismiss', usage)
      const targetRef = requirePositional(input, 1, { command: 'content dismiss', usage, message: 'targetRef is required (from content targets)' })
      await dismissContentTarget(project, { targetRef, addressedUrl: getString(input.values, 'addressed-url'), note: getString(input.values, 'note') }, { format: input.format })
    },
  },
  {
    path: ['content', 'restore'],
    usage: 'canonry content restore <project> <targetRef> [--format json]',
    help: 'Remove a persisted dismissal so an eligible target can appear again.',
    options: {},
    run: async input => {
      const { restoreContentTarget } = await import('../commands/content.js')
      const usage = 'canonry content restore <project> <targetRef> [--format json]'
      const project = requireProject(input, 'content restore', usage)
      const targetRef = requirePositional(input, 1, { command: 'content restore', usage, message: 'targetRef is required (from content dismissals)' })
      await restoreContentTarget(project, targetRef, { format: input.format })
    },
  },
  {
    path: ['content', 'targets'],
    usage:
      'canonry content targets <project> [--limit <n>] [--include-in-progress] [--ownable] [--winnability-class <ownable|ceded>] [--format json]',
    options: {
      limit: { type: 'string' },
      'include-in-progress': { type: 'boolean' },
      ownable: { type: 'boolean' },
      'winnability-class': { type: 'string' },
    },
    run: async (input) => {
      const { listContentTargets } = await import('../commands/content.js')
      const usage =
        'canonry content targets <project> [--limit <n>] [--include-in-progress] [--ownable] [--winnability-class <ownable|ceded>] [--format json]'
      const project = requireProject(input, 'content targets', usage)
      const limit = parseIntegerOption(input, 'limit', {
        command: 'content targets',
        usage,
        message: '--limit must be a non-negative integer',
      })
      const rawWinnabilityClass = input.values['winnability-class']
      let winnabilityClass: 'ownable' | 'ceded' | undefined
      if (typeof rawWinnabilityClass === 'string') {
        const parsed = winnabilityClassSchema.safeParse(rawWinnabilityClass)
        if (!parsed.success) {
          throw usageError('Error: --winnability-class must be "ownable" or "ceded"', { message: usage })
        }
        winnabilityClass = parsed.data
      }
      await listContentTargets(project, {
        limit,
        includeInProgress: input.values['include-in-progress'] === true,
        ownable: input.values.ownable === true,
        winnabilityClass,
        format: input.format,
      })
    },
  },
  {
    path: ['content', 'sources'],
    usage: 'canonry content sources <project> [--format json]',
    options: {},
    run: async (input) => {
      const { listContentSources } = await import('../commands/content.js')
      const usage = 'canonry content sources <project> [--format json]'
      const project = requireProject(input, 'content sources', usage)
      await listContentSources(project, { format: input.format })
    },
  },
  {
    path: ['content', 'gaps'],
    usage: 'canonry content gaps <project> [--format json]',
    options: {},
    run: async (input) => {
      const { listContentGaps } = await import('../commands/content.js')
      const usage = 'canonry content gaps <project> [--format json]'
      const project = requireProject(input, 'content gaps', usage)
      await listContentGaps(project, { format: input.format })
    },
  },
  ...(['analysis', 'saved-brief'] as const).map((kind): CliCommandSpec => ({
    path: ['content', kind],
    usage: SAVED_CONTENT_USAGE[kind],
    help: 'Read a saved recommendation without calling a provider. Missing results return NOT_FOUND.',
    options: {},
    run: async input => {
      const { showSavedContent } = await import('../commands/content.js')
      const command = `content ${kind}`
      const usage = SAVED_CONTENT_USAGE[kind]
      const project = requireProject(input, command, usage)
      const targetRef = requirePositional(input, 1, { command, usage, message: 'targetRef is required' })
      await showSavedContent(project, targetRef, kind, input.format)
    },
  })),
  {
    path: ['content', 'analyze'],
    usage: 'canonry content analyze <project> <targetRef> [--provider <p>] [--model <m>] [--force] [--format json]',
    help: 'Explain a recommendation. A cache miss or --force uses provider credits. Use content analysis for saved results only.',
    options: { provider: { type: 'string' }, model: { type: 'string' }, force: { type: 'boolean' } },
    run: async input => {
      const { analyzeContent } = await import('../commands/content.js')
      const usage = 'canonry content analyze <project> <targetRef> [--provider <p>] [--model <m>] [--force]'
      const project = requireProject(input, 'content.analyze', usage)
      const targetRef = requirePositional(input, 1, { command: 'content.analyze', usage, message: 'targetRef is required' })
      await analyzeContent(project, targetRef, {
        provider: getString(input.values, 'provider'), model: getString(input.values, 'model'),
        force: input.values.force === true, format: input.format,
      })
    },
  },
  {
    path: ['content', 'brief'],
    usage:
      'canonry content brief <project> <targetRef> [--provider <p>] [--model <m>] [--force] [--format json]',
    options: {
      provider: { type: 'string' },
      model: { type: 'string' },
      force: { type: 'boolean' },
    },
    run: async (input) => {
      const { generateContentBrief } = await import('../commands/content.js')
      const usage =
        'canonry content brief <project> <targetRef> [--provider <p>] [--model <m>] [--force] [--format json]'
      const project = requireProject(input, 'content brief', usage)
      const targetRef = requirePositional(input, 1, {
        command: 'content brief',
        usage,
        message: `targetRef is required (from \`canonry content targets ${shellQuote(project)}\`)`,
      })
      await generateContentBrief(project, targetRef, {
        provider: typeof input.values.provider === 'string' ? input.values.provider : undefined,
        model: typeof input.values.model === 'string' ? input.values.model : undefined,
        force: input.values.force === true,
        format: input.format,
      })
    },
  },
  {
    path: ['content', 'map'],
    usage: 'canonry content map <project> [--format json]',
    options: {},
    run: async (input) => {
      const { contentMap } = await import('../commands/content.js')
      const usage = 'canonry content map <project> [--format json]'
      const project = requireProject(input, 'content map', usage)
      await contentMap(project, { format: input.format })
    },
  },
]
