/** Shared AI visibility evidence labels for the browser and CLI. */
export const VISIBILITY_DISPLAY_COPY = { ambiguous: 'Property identity unverified' } as const

/** Why a mention rate is unavailable when no answer could be attributed. */
export const UNATTRIBUTED_MENTION_REASON = 'No answer could be tied to one property by name'

/** Name excluded answers beside the denominator that admits attributable evidence only. */
export function unattributedAnswersLabel(value: { denominator?: number | null; unattributed?: number }): string | null {
  if (value.denominator === null || value.denominator === undefined) return null
  if (value.unattributed === undefined || value.unattributed <= 0) return null
  return `${value.unattributed} of ${value.denominator + value.unattributed} answers could not be tied to one property by name`
}

/**
 * Name the saved answers a citation rate could not check beside its
 * denominator: their source-link capture was incomplete, so they are in
 * neither side of the rate. The total is every saved answer the rate read.
 */
export function uncheckedSourcesLabel(value: { denominator?: number | null; unchecked?: number; citationNotMeasured?: number }): string | null {
  if (value.denominator === null || value.denominator === undefined) return null
  if (value.unchecked === undefined || value.unchecked <= 0) return null
  const total = value.denominator + value.unchecked + (value.citationNotMeasured ?? 0)
  return `${value.unchecked} of ${total} ${total === 1 ? 'answer' : 'answers'} had sources that could not be checked`
}

/** Why a mention is not measured: no Property the answer was asked for has a name that counts as a mention. */
export const NAME_UNCONFIRMED_REASON = 'No name counts as a mention yet. A name without your brand counts only after someone confirms it.'

/** Why a citation is not measured: the answer's engine returns no sources (a local model with no web access). */
export const CITATION_NOT_MEASURED_REASON = 'The engine returns no sources, so whether it cites you is not measured.'

/**
 * Name the answers a citation rate left out because their engine returns no
 * sources. They are in neither side of the rate; the total is every saved
 * answer the rate read.
 */
export function citationNotMeasuredLabel(value: { denominator?: number | null; unchecked?: number; citationNotMeasured?: number }): string | null {
  if (value.denominator === null || value.denominator === undefined) return null
  if (value.citationNotMeasured === undefined || value.citationNotMeasured <= 0) return null
  const total = value.denominator + (value.unchecked ?? 0) + value.citationNotMeasured
  return `${value.citationNotMeasured} of ${total} ${total === 1 ? 'answer' : 'answers'} came from engines that return no sources`
}
