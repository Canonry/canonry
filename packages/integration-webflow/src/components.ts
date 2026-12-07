import { WebflowApiError, type WebflowComponentProperty, type WebflowPageContent, type WebflowPageContentNode } from './types.js'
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
  return [...new Set([...inherited.keys(), ...local.keys()])].map(propertyId => ({
    propertyId,
    default: inherited.get(propertyId) ?? null,
    override: local.get(propertyId) ?? null,
    effective: local.get(propertyId) ?? inherited.get(propertyId)!,
  }))
}

async function definition(client: WebflowClient, componentId: string, localeId?: string, branchId?: string) {
  try {
    const options = { localeId, branchId, cap: COMPONENT_CAP }
    const dom = await client.getComponentContent(componentId, options)
    const properties = await client.getComponentProperties(componentId, options)
    return {
      nodes: dom.rows, defaults: properties.rows,
      coverage: (dom.truncated || properties.truncated ? 'truncated' : 'complete') as WebflowComponentEvidence['coverage'],
    }
  } catch (error) {
    if (!(error instanceof WebflowApiError)) throw error
    return { nodes: [], defaults: [], coverage: error.kind === 'scope' ? 'scope' as const : 'unavailable' as const }
  }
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
        evidence.coverage = 'truncated'
        break
      }
      await visit(child, instancePath, [...ancestors, componentId])
    }
  }

  for (const node of content.nodes) {
    if (node.type !== 'component-instance') continue
    if (result.length >= MAX_EXPANDED) {
      result[result.length - 1]!.coverage = 'truncated'
      break
    }
    await visit(node, [], [])
  }
  return result
}
