import { RuleTester } from 'oxlint/plugins-dev'
import { describe, it } from 'vitest'
import { noFreshTestMigrations } from '../eslint-rules/product-test-cost.js'
import rule from '../eslint-rules/no-duplicate-test.js'

describe('product test work', () => {
  RuleTester.describe = describe
  RuleTester.it = it
  const read = "async () => expect((await app.inject('/projects')).statusCode).toBe(200)"
  const tester = new RuleTester({ languageOptions: { parserOptions: { lang: 'ts' } } })
  tester.run('no-duplicate-test', rule, {
    valid: [
      `describe('reader', () => { beforeEach(asReader); it('reads', ${read}) })
       describe('admin', () => { beforeEach(asAdmin); it('reads', ${read}) })`,
      `it.each([[0, 0], [0, 1], ['0', 0], [makeInput(), 0], [makeInput(), 0]])('validates %s', check)`,
      `it('reads', ${read})
       it('refuses a write', async () => expect((await app.inject({ method: 'POST', url: '/projects' })).statusCode).toBe(403))`,
    ],
    invalid: [
      { code: `it('reads', ${read})\ntest('lists', ${read})`, errors: [{ messageId: 'duplicate', line: 2 }] },
      { code: `it.each(['paid', 'organic', 'paid'])('classifies %s', check)`, errors: [{ messageId: 'row' }] },
      { code: `test.each([[0, 1], [1, 0], [0, 1]] as const)('computes %s', check)`, errors: [{ messageId: 'row' }] },
    ],
  })

  const migration = "import { migrate as upgrade } from '@canonry/canonry-db'"
  tester.run('no-fresh-test-migrations', noFreshTestMigrations, {
    valid: [
      `${migration}
       import { MIGRATION_VERSIONS as versions } from '@canonry/canonry-db'
       upgrade(db, versions.filter(row => row.version < 155))`,
    ],
    invalid: [
      { code: `${migration}
upgrade(db)`, errors: [{ messageId: 'migrate' }] },
    ],
  })
})
