import { WebflowApiError, type WebflowComponentProperty, type WebflowPageContent, type WebflowPageContentNode, type WebflowList } from './types.js'
import type { WebflowClient } from './webflow-client.js'

const MAX_DEFINITIONS = 10
const MAX_DEPTH = 4
const MAX_EXPANDED = 50
const COMPONENT_CAP = 100

type ComponentNode = Extract<WebflowPageContentNode, { type: 'component-instance' }>

export interface WebflowComponentEvidence {
  instancePath: string[]
  componentId: string
  coverage: 'complete' | 'truncated' | 'cycle' | 'scope' | 'unavailable'
  nodes: WebflowPageContentNode[]
  properties: Array<{
    propertyId: string
    default: WebflowComponentProperty | null
    override: WebflowComponentProperty | null
    effective: WebflowComponentProperty
  }>
}

function resolveProperties(defaults: WebflowComponentProperty[], overrides: WebflowComponentProperty[]) {
  const inherited = new Map(defaults.map(property => [property.propertyId, property]))
  const local = new Map(overrides.map(property => [property.propertyId, property]))
  return [...new Set([...inherited.keys(), ...local.keys()])].map(propertyId => {
    const fallback = inherited.get(propertyId)
    const override = local.get(propertyId)
    return {
      propertyId,
      default: fallback ?? null,
      override: override ?? null,
      effective: override ? { ...override, label: override.label || fallback?.label || '' } : fallback!,
    }
  })
}

async function readDefinitionPart<T>(read: Promise<WebflowList<T>>) {
  try {
    const { rows, truncated } = await read
    return { rows, coverage: truncated ? 'truncated' as const : 'complete' as const }
  } catch (error) {
    if (!(error instanceof WebflowApiError) || error.kind === 'rate_limited') throw error
    return { rows: [], coverage: error.kind === 'scope' ? 'scope' as const : 'unavailable' as const }
  }
}

async function definition(client: WebflowClient, componentId: string, localeId?: string, branchId?: string) {
  const options = { localeId, branchId, cap: COMPONENT_CAP }
  const dom = await readDefinitionPart(client.getComponentContent(componentId, options))
  const properties = await readDefinitionPart(client.getComponentProperties(componentId, options))
  const states = [dom.coverage, properties.coverage]
  const coverage: WebflowComponentEvidence['coverage'] = (['scope', 'unavailable', 'truncated'] as const).find(state => states.includes(state)) ?? 'complete'
  return { nodes: dom.rows, defaults: properties.rows, coverage }
}

/** Definitions are shared within one page/locale read. Overrides belong to each instance. */
export async function readPageComponents(
  client: WebflowClient,
  content: WebflowPageContent,
  localeId?: string,
): Promise<WebflowComponentEvidence[]> {
  const definitions = new Map<string, Awaited<ReturnType<typeof definition>>>()
  const result: WebflowComponentEvidence[] = []

  async function visit(node: ComponentNode, path: string[], ancestors: string[]) {
    const { componentId, propertyOverrides } = node
    const instancePath = [...path, node.id]
    let data = definitions.get(componentId)
    const cycle = ancestors.includes(componentId)
    const bounded = path.length >= MAX_DEPTH
    if (!cycle && !bounded && !data && definitions.size < MAX_DEFINITIONS) {
      data = await definition(client, componentId, localeId, content.branchId ?? undefined)
      definitions.set(componentId, data)
    }
    const nodes = cycle || bounded ? [] : data?.nodes ?? []
    const evidence: WebflowComponentEvidence = {
      instancePath, componentId, nodes,
      coverage: cycle ? 'cycle' : bounded ? 'truncated' : data?.coverage ?? 'truncated',
      properties: resolveProperties(cycle || bounded ? [] : data?.defaults ?? [], propertyOverrides),
    }
    result.push(evidence)
    for (const child of nodes) {
      if (child.type !== 'component-instance') continue
      if (result.length >= MAX_EXPANDED) {
        if (evidence.coverage === 'complete') evidence.coverage = 'truncated'
        break
      }
      await visit(child, instancePath, [...ancestors, componentId])
    }
  }

  for (const node of content.nodes) {
    if (node.type !== 'component-instance') continue
    if (result.length >= MAX_EXPANDED) {
      const last = result[result.length - 1]!
      if (last.coverage === 'complete') last.coverage = 'truncated'
      break
    }
    await visit(node, [], [])
  }
  return result
}
