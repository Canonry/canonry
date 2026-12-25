// Compare siblings only. The same assertion under different beforeEach hooks
// can protect different permissions, states or providers.
function testCall(callee) {
  return callee.type === 'Identifier' && (callee.name === 'it' || callee.name === 'test')
}

function primitive(node) {
  return node?.type === 'Literal' && (node.value === null ||
    ['string', 'boolean', 'number'].includes(typeof node.value))
}

/** @type {import('./restricted-syntax.js').OxlintRule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'Run each product scenario once.' },
    schema: [],
    messages: {
      duplicate: 'This repeats the test on line {{line}}. Check related outcomes on the first result or supply the distinct input or state that changes the outcome.',
      row: 'This input already appears on line {{line}}. Keep one row per distinct input.',
    },
  },
  create(context) {
    const siblings = new WeakMap()
    function remember(seen, key, node, messageId) {
      const line = seen.get(key)
      if (line) context.report({ node, messageId, data: { line } })
      else seen.set(key, node.loc.start.line)
    }
    return {
      CallExpression(node) {
        const { callee, parent } = node
        if (testCall(callee) && parent.type === 'ExpressionStatement') {
          const [title, callback] = node.arguments
          if (title?.type !== 'Literal' || typeof title.value !== 'string' ||
              callback?.type !== 'ArrowFunctionExpression' || callback.params.length) return
          const block = parent.parent
          if (block.type !== 'BlockStatement' && block.type !== 'Program') return
          if (!siblings.has(block)) siblings.set(block, new Map())
          remember(siblings.get(block), context.sourceCode.getText(callback), title, 'duplicate')
        }
        if (callee.type !== 'MemberExpression' || !testCall(callee.object) ||
            callee.property.name !== 'each' || parent.type !== 'CallExpression' || parent.callee !== node) return
        let table = node.arguments[0]
        if (table?.type === 'TSAsExpression') table = table.expression
        if (table?.type !== 'ArrayExpression') return
        const seen = new Map()
        for (const row of table.elements) {
          if (primitive(row)) remember(seen, JSON.stringify(row.value), row, 'row')
          else if (row?.type === 'ArrayExpression' && row.elements.every(primitive)) {
            remember(seen, JSON.stringify(row.elements.map(cell => cell.value)), row, 'row')
          }
        }
      },
    }
  },
}

export default rule
