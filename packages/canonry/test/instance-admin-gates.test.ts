import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

/**
 * `requireAdminSession` reads the role of a signed-in account and nothing else,
 * so every API key passes it: a key bound to one project, and a key narrower
 * than the install. On a project's own routes that is enough, because the auth
 * hook already keeps a project-bound key inside its project. On an
 * instance-level route it is not: a route there that checks only the role
 * hands install-wide data or actions to every key.
 *
 * So an instance-level route (one not under `/projects/:name`) whose handler
 * reaches `requireAdminSession` must also reach a gate that looks at the key
 * (`KEY_GATES`), or declare `projectBoundRefusal` so the auth hook refuses a
 * project-bound key, or be listed in `PROJECT_BOUND_KEY_ALLOWED` with the
 * reason a project-bound key may use it.
 *
 * The scan covers api-routes and canonry's own source, so it also sees the
 * routes canonry's server mounts itself through `registerAuthenticatedRoutes`
 * (the OAuth client routes, MCP, Aero), which the api-routes probe
 * (`project-bound-refusals.test.ts`) never builds. It follows calls and
 * function references into functions declared in the same module, and into the
 * gate helpers in api-routes' `auth.ts` (`requireProjectCreation` reaches
 * `requireAdminSession` there); a helper imported from any other module is not
 * followed.
 */

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../../..')
const SOURCE_ROOTS = ['packages/api-routes/src', 'packages/canonry/src'].map(root => path.join(repoRoot, root))

const ROUTE_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete'])

/** Gates that look at the key, not only the account's role. */
const KEY_GATES = new Set([
  // An admin account, or the install's own wildcard key.
  'requireInstanceAdministrator',
  // Refuses a project-bound key; otherwise the wildcard or an accounts scope.
  'requireBroadInstanceKey',
  'requireSecretExportScope',
  'requireOperator',
  // The entity's project must be the key's own project.
  'assertProjectScope',
])

/** Instance-level routes behind the role alone that a project-bound key may use, and why. */
const PROJECT_BOUND_KEY_ALLOWED: Readonly<Record<string, string>> = {
  'GET /keys': 'A project-bound key lists only the keys bound to its own project.',
  'POST /keys': 'A project-bound key creates only keys bound to its own project, never a broader one.',
  'POST /keys/:id/revoke': 'A project-bound key revokes only keys bound to its own project.',
  'GET /settings': 'Instance settings stay readable by a project-bound key by design (AGENTS.md, Deployment Posture).',
  'POST /google-marketing/callback/confirm/:confirmationId': 'Every API key is refused first: only the browser session that started the connection may confirm it.',
  'POST /apply': 'A project-bound key may apply only to its own project: the handler refuses any other target, a new project included (AGENTS.md, Deployment Posture).',
  'POST /apply/preview': 'The preview runs the checks POST /apply runs, so a project-bound key may preview only its own project.',
}

interface RouteFinding {
  route: string
  file: string
  keyGates: string[]
  declaresProjectBoundRefusal: boolean
}

function sourceFiles(): string[] {
  return SOURCE_ROOTS.flatMap(root => fs.readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.ts'))
    .map(entry => path.join(entry.parentPath, entry.name)))
}

function routeUrl(node: ts.Expression | undefined, source: ts.SourceFile): string | undefined {
  if (!node) return undefined
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text.startsWith('/') ? node.text : undefined
  if (ts.isTemplateExpression(node)) return node.head.text.startsWith('/') ? node.getText(source).slice(1, -1) : undefined
  return undefined
}

function declaresProjectBoundRefusal(options: ts.Expression): boolean {
  if (!ts.isObjectLiteralExpression(options)) return false
  return options.properties.some(property => ts.isPropertyAssignment(property)
    && property.name.getText() === 'config'
    && ts.isObjectLiteralExpression(property.initializer)
    && property.initializer.properties.some(inner => inner.name?.getText() === 'projectBoundRefusal'))
}

/** Functions a name can reach in one module: declarations, and functions assigned to a variable, at any depth. */
function moduleFunctions(source: ts.SourceFile): Map<string, ts.Node[]> {
  const functions = new Map<string, ts.Node[]>()
  const collect = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      functions.set(node.name.text, [...(functions.get(node.name.text) ?? []), node])
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
      && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
      functions.set(node.name.text, [...(functions.get(node.name.text) ?? []), node.initializer])
    }
    ts.forEachChild(node, collect)
  }
  collect(source)
  return functions
}

/** The gate helpers' module. A route that calls one of its functions is followed into it. */
const GATE_MODULE = path.join(repoRoot, 'packages/api-routes/src/auth.ts')
const gateFunctions = moduleFunctions(ts.createSourceFile(GATE_MODULE, fs.readFileSync(GATE_MODULE, 'utf8'), ts.ScriptTarget.Latest, true))

/** Names that reach `requireAdminSession`: the function itself and every gate helper whose body calls it. */
const ADMIN_SESSION_CALLERS = new Set(['requireAdminSession', ...[...gateFunctions]
  .filter(([, nodes]) => nodes.some(node => node.getText().includes('requireAdminSession(')))
  .map(([name]) => name)])

/** Every route in one module whose handler reaches `requireAdminSession`. */
function routesReachingAdminSession(file: string): RouteFinding[] {
  const text = fs.readFileSync(file, 'utf8')
  if (![...ADMIN_SESSION_CALLERS].some(name => text.includes(`${name}(`))) return []
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)

  // Functions a name can reach: this module's own, then the gate helpers.
  const functions = moduleFunctions(source)
  const reachable = (name: string): ts.Node[] =>
    functions.get(name) ?? (file === GATE_MODULE ? undefined : gateFunctions.get(name)) ?? []

  const reachedNames = (roots: readonly ts.Node[]): Set<string> => {
    const names = new Set<string>()
    const visited = new Set<ts.Node>()
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) {
        names.add(node.text)
        for (const fn of reachable(node.text)) {
          if (visited.has(fn)) continue
          visited.add(fn)
          visit(fn)
        }
      }
      ts.forEachChild(node, visit)
    }
    for (const root of roots) visit(root)
    return names
  }

  const findings: RouteFinding[] = []
  const visitRoutes = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ROUTE_METHODS.has(node.expression.name.text) && node.arguments.length >= 2) {
      const [first, ...rest] = node.arguments
      const url = routeUrl(first, source)
      if (url) {
        const names = reachedNames(rest)
        if (names.has('requireAdminSession')) {
          findings.push({
            route: `${node.expression.name.text.toUpperCase()} ${url}`,
            file: path.relative(repoRoot, file),
            keyGates: [...names].filter(name => KEY_GATES.has(name)).sort(),
            declaresProjectBoundRefusal: rest.some(declaresProjectBoundRefusal),
          })
        }
      }
    }
    ts.forEachChild(node, visitRoutes)
  }
  visitRoutes(source)
  return findings
}

describe('instance-level routes behind an account role', () => {
  const findings = sourceFiles().flatMap(routesReachingAdminSession)
  const roleOnly = findings.filter(finding => !finding.route.split(' ')[1]!.startsWith('/projects/:')
    && finding.keyGates.length === 0
    && !finding.declaresProjectBoundRefusal)

  it('finds the routes it should', () => {
    const routes = findings.map(finding => finding.route)
    // Gated on the key as well, in api-routes and in a helper the handler calls.
    expect(routes).toEqual(expect.arrayContaining(['GET /users', 'POST /projects', 'POST /runs/:id/cancel']))
    // Behind the role alone, listed below.
    expect(routes).toEqual(expect.arrayContaining(['GET /keys', 'GET /settings']))
    // Project routes, which the auth hook confines.
    expect(routes.some(route => route.startsWith('GET /projects/:name/'))).toBe(true)
  })

  it('also check the key, refuse a project-bound key, or say why a project-bound key may use them', () => {
    const unlisted = roleOnly
      .filter(finding => !(finding.route in PROJECT_BOUND_KEY_ALLOWED))
      .map(finding => `${finding.route} (${finding.file}) checks only the account role`)
    expect(unlisted).toEqual([])
  })

  it('lists no route that no longer needs it', () => {
    const stale = Object.keys(PROJECT_BOUND_KEY_ALLOWED).filter(route => !roleOnly.some(finding => finding.route === route))
    expect(stale).toEqual([])
  })
})
