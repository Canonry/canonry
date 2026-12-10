import {
  describeError,
  mapWithConcurrency,
  type ProjectDto,
  type ProjectOverviewDto,
} from '@canonry/canonry-contracts'
import type { ApiClient } from './client.js'
import { CliError, EXIT_SYSTEM_ERROR } from './cli-error.js'

/**
 * `--all --format json` puts this in a project's place when its overview
 * couldn't be read, so every project keeps its place in the array.
 */
export interface UnreadProjectOverview {
  project: ProjectDto
  error: { code: string; message: string }
}

export interface ReadFailure {
  code: string
  message: string
  /** A network, server or internal failure, which a retry may clear. */
  system: boolean
}

export type PortfolioRead =
  | { project: ProjectDto; overview: ProjectOverviewDto }
  | { project: ProjectDto; failure: ReadFailure }

export function readFailure(err: unknown): ReadFailure {
  return err instanceof CliError
    ? { code: err.code, message: err.message, system: err.exitCode === EXIT_SYSTEM_ERROR }
    : { code: 'CLI_ERROR', message: describeError(err), system: true }
}

export async function readPortfolioOverviews(
  client: ApiClient,
  { location, since }: { location?: string; since?: string },
): Promise<PortfolioRead[]> {
  try {
    const entries = await client.getProjectOverviews({ location, since })
    return entries.map(entry => 'error' in entry
      ? { project: entry.project, failure: { ...entry.error, system: entry.error.code === 'INTERNAL_ERROR' } }
      : { project: entry.project, overview: entry })
  } catch (error) {
    // Older hosts lack this collection route. Do not retry permission failures.
    if (!(error instanceof CliError) || error.details?.httpStatus !== 404) throw error
  }
  const projects = await client.listProjects()
  return mapWithConcurrency(projects, 4, async (project): Promise<PortfolioRead> => {
    try {
      return { project, overview: await client.getProjectOverview(project.name, { location, since }) }
    } catch (err) {
      return { project, failure: readFailure(err) }
    }
  })
}

export function portfolioEntries(reads: readonly PortfolioRead[]): (ProjectOverviewDto | UnreadProjectOverview)[] {
  return reads.map(read => 'overview' in read
    ? read.overview
    : { project: read.project, error: { code: read.failure.code, message: read.failure.message } })
}
