import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { build } from 'rolldown'
import { dts } from 'rolldown-plugin-dts'

// Emit the public graph in one checked compiler pass. A private directory
// prevents deleted or partially written declarations surviving into a build.
const out = mkdtempSync(join(realpathSync(tmpdir()), 'canonry-types-'))
try {
  execFileSync(process.execPath, [
    '../../scripts/typecheck.mjs', '-p', 'scripts/tsconfig.dts.json',
    '--checkers', '1', '--outDir', out,
  ], { stdio: 'inherit' })

  // Point the bundler at the checked declarations, including private packages
  // whose directory name differs from their package name.
  const paths = {}
  for (const dir of readdirSync(join(out, 'packages'))) {
    const { name } = JSON.parse(readFileSync(join('..', dir, 'package.json'), 'utf8'))
    const entry = `./packages/${dir}/src/index.d.ts`
    if (existsSync(join(out, entry))) paths[name] = [entry]
  }
  const tsconfig = join(out, 'tsconfig.json')
  writeFileSync(tsconfig, JSON.stringify({ compilerOptions: { paths } }))
  await build({
    cwd: join(out, 'packages/canonry'),
    input: './src/index.d.ts',
    external(id) {
      if (id.startsWith('@canonry/canonry-')) {
        if (!Object.hasOwn(paths, id)) throw new Error(`Missing private declaration for ${id}. Check scripts/tsconfig.dts.json.`)
        return false
      }
      return !id.startsWith('.') && !id.startsWith('\0') && !isAbsolute(id)
    },
    onLog(level, log, handler) {
      handler(log.code === 'UNRESOLVED_IMPORT' ? 'error' : level, log)
    },
    plugins: [dts({ dtsOnly: true, generator: 'oxc', tsconfig })],
    output: { dir: resolve('dist'), format: 'es', cleanDir: false },
  })
} finally {
  rmSync(out, { recursive: true, force: true })
}
