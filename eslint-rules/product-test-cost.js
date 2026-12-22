// Check the command position only. A package name in a CLI argument, fixture,
// mock declaration or assertion is ordinary product data.
const tool = /^\s*["']?(?:[^\s"']*[/\\])?(?:git|npm|npx|pnpm|pnpx|yarn|oxlint|eslint|biome|vite|vitest|tsup|tsc|tsgo|esbuild|rollup|turbo)(?:-cli)?(?:\.(?:cmd|exe|[cm]?js))?["']?(?:$|[\s;&|])/i
const childProcess = /^(?:node:)?child_process$/
const launch = /^(?:exec(?:File)?|spawn)(?:Sync)?$|^fork$/

function literal(node) {
  if (node?.type === 'TemplateLiteral') return node.quasis[0].value.cooked
  return node?.type === 'Literal' ? node.value : undefined
}

function moduleName(node) {
  if (node?.type === 'AwaitExpression') node = node.argument
  if (node?.type === 'ImportExpression') return literal(node.source)
  if (node?.type === 'CallExpression' && node.callee.name === 'require') return literal(node.arguments[0])
}

/** @type {import('./restricted-syntax.js').OxlintRule} */
export const noProductTestTools = {
  meta: {
    type: 'problem', schema: [],
    messages: {
      tools: 'Starting developer tools in a product test slows every verification. Exercise the Canonry operation directly or move the check to its tooling or release workflow.',
    },
  },
  create(context) {
    if (!context.sourceCode.text.includes('child_process')) return {}
    const functions = new Set()
    const namespaces = new Set()

    // Match the referenced binding. Mocks and injected callbacks often share
    // the imported function's name, but do not start a child process.
    function binding(id) {
      if (id?.type !== 'Identifier') return
      for (let scope = context.sourceCode.getScope(id); scope; scope = scope.upper) {
        const variable = scope.set.get(id.name)
        if (variable) return variable.defs[0]?.name
      }
    }
    function isLauncher(fn) {
      if (fn?.type === 'MemberExpression') {
        return launch.test(fn.property.name ?? literal(fn.property))
          && (namespaces.has(binding(fn.object)) || childProcess.test(moduleName(fn.object)))
      }
      return functions.has(binding(fn))
    }
    function wrapped(node) {
      return node?.type === 'CallExpression'
        && (node.callee.name ?? node.callee.property?.name) === 'promisify' && isLauncher(node.arguments[0])
    }
    return {
      ImportDeclaration(node) {
        if (!childProcess.test(node.source.value)) return
        for (const spec of node.specifiers) {
          if (spec.type !== 'ImportSpecifier') namespaces.add(spec.local)
          else if (launch.test(spec.imported.name)) functions.add(spec.local)
        }
      },
      VariableDeclarator(node) {
        if (node.id.type === 'Identifier' && (wrapped(node.init) || isLauncher(node.init))) functions.add(node.id)
        if (!childProcess.test(moduleName(node.init))) return
        if (node.id.type === 'Identifier') namespaces.add(node.id)
        if (node.id.type === 'ObjectPattern') {
          for (const prop of node.id.properties) {
            if (launch.test(prop.key?.name)) functions.add(prop.value)
          }
        }
      },
      CallExpression(node) {
        if (!isLauncher(node.callee) && !wrapped(node.callee)) return
        const [program, args] = node.arguments
        const command = literal(program)
        const argv = args?.type === 'ArrayExpression' ? args.elements : []
        const nodeBin = program?.property?.name === 'execPath' || command === 'node'
        const shell = /^(?:.*\/)?(?:sh|bash|zsh)$/.test(command) && literal(argv[0]) === '-c'
        if (tool.test(command) || (nodeBin && tool.test(literal(argv[0]))) || (shell && tool.test(literal(argv[1])))) {
          context.report({ node, messageId: 'tools' })
        }
      },
    }
  },
}

/** @type {import('./restricted-syntax.js').OxlintRule} */
export const noFreshTestMigrations = {
  meta: {
    type: 'problem', schema: [],
    messages: {
      migrate: 'Use createTestDatabase() from packages/db/test/fixture.ts to clone the migrated schema instead of replaying SQL on each connection. Reserve migrate and MIGRATION_VERSIONS for upgrade scenarios.',
    },
  },
  create(context) {
    if (!context.sourceCode.text.includes('migrate')) return {}
    let migration
    let historical = false
    return {
      ImportDeclaration(node) {
        if (node.source.value !== '@canonry/canonry-db' || node.importKind === 'type') return
        for (const spec of node.specifiers) {
          if (spec.importKind === 'type') continue
          if (spec.imported?.name === 'MIGRATION_VERSIONS') historical = true
          if (spec.imported?.name === 'migrate') migration = spec
        }
      },
      'Program:exit'() {
        if (migration && !historical) context.report({ node: migration, messageId: 'migrate' })
      },
    }
  },
}
