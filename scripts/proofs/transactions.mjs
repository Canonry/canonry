// Finite check over direct, statically named SQLite transaction sites. Assume
// ordinary built-ins, sound signatures, JSON/row data and synchronous product
// helpers (including injected void hooks) that do not retain their arguments.
// No claim about helper internals, dynamic dispatch, SQL effects or rollback.
import assert from 'node:assert/strict'
import { globSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import * as ts from 'typescript/ast'
import { API, TypeFlags } from 'typescript/sync'

function fileOf(node) {
  return relative(process.cwd(), node.getSourceFile().fileName).split(sep).join('/')
}

function requireAt(node, condition, reason) {
  if (condition) return
  const { line } = node.getSourceFile().getLineAndCharacterOfPosition(node.getStart())
  assert.fail(fileOf(node) + ':' + (line + 1) + ' ' + reason)
}

function walk(node, visit) {
  visit(node)
  node.forEachChild(child => walk(child, visit))
}

function owner(node) {
  let current = node.parent
  while (current && !ts.isFunctionLikeDeclaration(current)) {
    // An instance initializer executes when the class is constructed, which
    // can be after its enclosing transaction has committed.
    requireAt(node, !ts.isPropertyDeclaration(current), 'Transaction captured by a class field')
    current = current.parent
  }
  return current
}

function parameters(fn) {
  // TypeScript erases a leading this parameter before assigning arguments.
  return fn.parameters.filter(param => param.name.kind !== ts.SyntaxKind.ThisKeyword && param.name.text !== 'this')
}

function directCall(ref) {
  requireAt(ref, ts.isCallExpression(ref.parent) && ref.parent.expression === ref, 'Expected a direct call')
  return ref.parent
}

function literalKey(key) {
  while (ts.isParenthesizedExpression(key) || ts.isAsExpression(key) || ts.isNonNullExpression(key)
    || ts.isTypeAssertion(key) || ts.isSatisfiesExpression(key)) key = key.expression
  if (ts.isStringLiteralLikeNode(key)) return key.text
}

function member(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text
  if (ts.isElementAccessExpression(node)) return literalKey(node.argumentExpression)
}

const deferred = new Set(['then', 'catch', 'finally', 'setTimeout', 'setImmediate', 'setInterval',
  'queueMicrotask', 'nextTick', 'addEventListener', 'on', 'once', 'requestAnimationFrame'])

function collect({ program, languageService, checker }) {
  const sites = new Set()
  const forwarded = new Set()
  const inputs = new Set()
  // Traversal and consumption visit the same calls. Each checker query is
  // a synchronous request to the TypeScript process. Reuse answers only
  // for this immutable program and still validate each use in context.
  const signatures = new WeakMap()
  const thenProperties = new WeakMap()
  function signatureFor(call) {
    if (!signatures.has(call)) signatures.set(call, checker.getResolvedSignature(call))
    return signatures.get(call)
  }
  const declaration = call => signatureFor(call).declaration?.resolve()
  function uses(binding) {
    const symbol = checker.getSymbolAtLocation(binding)
    requireAt(binding, symbol, 'Unresolved local')
    const refs = checker.getReferencesToSymbolInFile(binding.getSourceFile().fileName, symbol).map(ref => ref.resolve())
    requireAt(binding, refs.includes(binding), 'Missing declaration')
    return refs.filter(ref => ref !== binding)
  }

  // A callback passed through a parameter belongs to its actual production
  // callers. Resolve imported aliases too, and refuse any other use of the
  // wrapper or reassignment of the parameter.
  function bind(callback) {
    if (ts.isArrowFunction(callback)) {
      sites.add(callback)
      return
    }
    const param = ts.isIdentifier(callback) && checker.getSymbolAtLocation(callback)?.valueDeclaration?.resolve()
    requireAt(callback, param && ts.isParameterDeclaration(param) && !param.initializer
      && ts.isFunctionDeclaration(param.parent), 'Unresolved transaction callback')
    inputs.add(callback)
    if (forwarded.has(param)) return
    forwarded.add(param)
    const wrapper = param.parent
    const position = parameters(wrapper).indexOf(param)
    requireAt(param, position >= 0 && !param.dotDotDotToken, 'Ambiguous transaction parameter')
    const name = wrapper.name
    let count = 0
    for (const group of languageService.getReferencedSymbolsForNode(name, name.getStart())) {
      for (const ref of group.references) {
        const node = ref.resolve()
        if (node === name || ts.isImportSpecifier(node.parent)) continue
        const call = directCall(node)
        requireAt(node, declaration(call) === wrapper && call.arguments[position]
          && !call.arguments.some(ts.isSpreadElement), 'Ambiguous transaction wrapper call')
        bind(call.arguments[position])
        count++
      }
    }
    requireAt(name, count, 'No transaction wrapper callers')
  }

  // Read the instantiated callback contract even for a zero-argument arrow.
  // The two nested savepoint interfaces deliberately expose only a subset.
  function transaction(call) {
    const signature = signatureFor(call)
    const source = signature.declaration?.resolve()
    requireAt(call, source && call.arguments.length, 'Unresolved transaction')
    const file = fileOf(source)
    if (file.endsWith('/drizzle-orm/sqlite-core/db.d.ts')) {
      const callback = checker.getTypeOfSymbolAtLocation(signature.getParameters()[0], call)
      const handle = checker.getTypeOfSymbolAtLocation(callback.getCallSignatures()[0].getParameters()[0], call)
      requireAt(call, handle.getSymbol()?.name === 'SQLiteTransaction'
        && checker.getTypeArguments(handle)[0]?.value === 'sync', 'Expected synchronous SQLite')
    } else {
      requireAt(call, file.endsWith('/@types/better-sqlite3/index.d.ts') || file === 'packages/api-routes/src/journeys.ts'
        || file === 'packages/api-routes/src/agent-journey-capture.ts', 'Unknown transaction source')
    }
    bind(call.arguments[0])
  }

  for (const file of program.getRootFileNames()) {
    walk(program.getSourceFile(file), node => {
      if (ts.isBindingElement(node)) {
        const name = node.propertyName ?? node.name
        const key = name && ts.isComputedPropertyName(name) ? literalKey(name.expression) : name?.text
        if (key === 'transaction') {
          requireAt(node, !checker.getTypeAtLocation(node.name).getCallSignatures().length, 'Aliased transaction method')
        }
      }
      if (member(node) === 'transaction') transaction(directCall(node))
    })
  }
  assert.ok(sites.size, 'No SQLite transaction bodies found')

  // Follow a captured handle into immediately called local closures, ordinary
  // array iteration, or a helper that only calls its callback directly.
  function capture(fn, root) {
    if (fn === root) return
    const parent = fn.parent
    if (ts.isVariableDeclaration(parent)) {
      for (const use of local(parent)) {
        directCall(use)
        requireAt(use, owner(use) === root, 'Transaction closure may escape')
      }
      return
    }
    requireAt(fn, ts.isCallExpression(parent) && owner(fn) === root
      && !parent.arguments.some(ts.isSpreadElement), 'Deferred transaction capture')
    const target = declaration(parent)
    if (target && parent.arguments[0] === fn && fileOf(target).endsWith('/lib.es5.d.ts')
      && ['forEach', 'every'].includes(target.name?.text)) return
    requireAt(parent, target && ts.isFunctionDeclaration(target) && target.body && !target.asteriskToken
      && !target.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword), 'Unknown closure consumer')
    const param = parameters(target)[parent.arguments.indexOf(fn)]
    requireAt(fn, param && !param.dotDotDotToken && ts.isIdentifier(param.name), 'Unknown callback parameter')
    for (const ref of uses(param.name)) {
      directCall(ref)
      requireAt(ref, owner(ref) === target, 'Deferred transaction closure')
    }
  }

  function local(variable) {
    requireAt(variable, ts.isIdentifier(variable.name) && (variable.parent.flags & ts.NodeFlags.Const), 'Mutable transaction alias')
    const refs = uses(variable.name)
    requireAt(variable, refs.length, 'Unused transaction alias')
    return refs
  }

  // A handle may feed a synchronous project helper or a statement. Builders
  // are lazy thenables. Every use must end at a synchronous SQLite operation,
  // including both arms of a conditional using a shared insert builder.
  function consume(value, root, builder = false) {
    capture(owner(value), root)
    while (ts.isAsExpression(value.parent) || ts.isParenthesizedExpression(value.parent)) value = value.parent
    const parent = value.parent
    if (ts.isVariableDeclaration(parent)) {
      for (const ref of local(parent)) consume(ref, root, builder)
    } else if (!builder && ts.isCallExpression(parent) && parent.arguments.includes(value)) {
      const target = declaration(parent)
      requireAt(parent, target && /^(?:apps|packages)\//.test(fileOf(target))
        && (target.getSourceFile() !== root.getSourceFile() || target.pos < root.pos || target.end > root.end),
        'Unknown transaction consumer')
    } else {
      requireAt(value, ts.isPropertyAccessExpression(parent) && parent.expression === value, 'Transaction value may escape')
      const call = directCall(parent)
      requireAt(call, signatureFor(call).declaration?.path.includes('/drizzle-orm/sqlite-core/'),
        'Unknown transaction method')
      if (!['run', 'get', 'all'].includes(member(parent))) consume(call, root, true)
    }
  }

  // The only opaque results accepted at this boundary are data reads, a JSON
  // projection and the synchronous result of another verified callback.
  function opaque(value) {
    if (ts.isIdentifier(value)) {
      const local = checker.getSymbolAtLocation(value)?.valueDeclaration?.resolve()
      return local && ts.isVariableDeclaration(local) && (local.parent.flags & ts.NodeFlags.Const)
        && local.initializer && ts.isCallExpression(local.initializer) && opaque(local.initializer)
    }
    if (!ts.isCallExpression(value)) return false
    const target = declaration(value)
    if (!target) return false
    const file = fileOf(target)
    if (file.endsWith('/lib.es5.d.ts')) return target.parent.name?.text === 'JSON' && target.name.text === 'parse' && value.arguments.length === 1
    if (file.endsWith('/@types/better-sqlite3/index.d.ts') || file === 'apps/mcp-gateway/src/store.ts') return target.name.text === 'get'
    if (file === 'packages/api-routes/src/notification-writes.ts') return target.name.text === 'notificationAuditDiff'
    if (file === 'packages/api-routes/src/measurement-draft-repo.ts') return target.name.text === 'replayReceipt'
    if (ts.isFunctionTypeNode(target) && ts.isParameterDeclaration(target.parent)
      && checker.getSymbolAtLocation(value.expression)?.valueDeclaration?.resolve() === target.parent) {
      bind(value.expression)
      return true
    }
    return false
  }

  // Node callback I/O can return void and capture the outer database instead
  // of the transaction variable. Inspect the selected overload and arguments
  // so aliases of functions such as fs.readFile cannot bypass the check.
  function nodeCallback(call, target) {
    if (!target || !call.arguments?.length || !fileOf(target).includes('/@types/node/')) return false
    const params = target.parameters ? parameters(target) : []
    function callable(node) {
      const type = checker.getTypeAtLocation(node)
      return (type.isUnionType() ? type.getTypes() : [type]).some(part => part.getCallSignatures().length)
    }
    return call.arguments.some((arg, i) => ts.isSpreadElement(arg) || callable(arg) || (params[i] && callable(params[i])))
  }

  // Check actual expression types, including discarded calls and all union
  // members. Checking just the inferred callback result misses floated work.
  function check(root) {
    const expressions = new Set()
    walk(root, node => {
      if (ts.isFunctionLikeDeclaration(node) && node.body) {
        requireAt(node, !node.asteriskToken && !node.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword), 'Suspending transaction callback')
        if (!ts.isBlock(node.body)) expressions.add(node.body)
      }
      requireAt(node, !ts.isAwaitExpression(node) && !ts.isYieldExpression(node) && !node.awaitModifier, 'Transaction suspension')
      if (ts.isReturnStatement(node) && node.expression) expressions.add(node.expression)
      if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node)) {
        const callee = node.expression ?? node.tag
        const target = declaration(node)
        requireAt(node, !deferred.has(member(callee) ?? callee.text)
          && !deferred.has(target?.name?.text) && !nodeCallback(node, target), 'Deferred work inside transaction')
        expressions.add(node)
      }
    })
    const [param] = root.parameters
    requireAt(root, root.parameters.length <= 1 && !param?.dotDotDotToken && !param?.initializer, 'Unexpected transaction parameters')
    if (param && ts.isIdentifier(param.name)) {
      for (const ref of uses(param.name)) consume(ref, root)
    } else if (param) {
      requireAt(param, ts.isCallExpression(root.parent) && declaration(root.parent) &&
        fileOf(declaration(root.parent)).endsWith('/@types/better-sqlite3/index.d.ts'), 'Destructured transaction handle')
    }
    const nodes = [...expressions]
    const types = checker.getTypeAtLocation(nodes)
    for (const [i, type] of types.entries()) {
      const node = nodes[i]
      for (const part of type.isUnionType() ? type.getTypes() : [type]) {
        if (part.flags & (TypeFlags.AnyOrUnknown | TypeFlags.InstantiableNonPrimitive)) {
          requireAt(node, !part.isErrorType() && opaque(node), 'Unresolved transaction result')
        }
        if (!thenProperties.has(part)) thenProperties.set(part, part.getProperty('then'))
        const then = thenProperties.get(part)
        if (!then) continue
        requireAt(node, then.declarations.length === 1 && then.declarations[0].path.endsWith('/drizzle-orm/query-promise.d.ts'),
          'Promise inside transaction')
        consume(node, root, true)
      }
    }
  }

  for (const root of sites) check(root)
  for (const param of forwarded) {
    for (const ref of uses(param.name)) requireAt(ref, inputs.has(ref), 'Callback may escape')
  }
  return [...sites].map(fn => ({ file: fileOf(fn), start: fn.getStart() }))
}

export function transactionSites() {
  const api = new API()
  try {
    const rootFiles = globSync('{apps,packages}/*/{src,plugin,bin}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}').sort().map(file => resolve(file))
    const options = api.parseConfigFile(resolve('tsconfig.base.json')).options
    const compilerOptions = { ...options, allowJs: true }
    const snapshot = api.createSnapshot({ createPrograms: [{ rootFiles, compilerOptions }] })
    return collect(snapshot.getProject(snapshot.operation.createdPrograms[0].id))
  } finally {
    api.close()
  }
}
