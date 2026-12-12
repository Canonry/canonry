import { isAbsolute } from 'node:path'
import { defineConfig } from 'rolldown'
import { dts } from 'rolldown-plugin-dts'

export default defineConfig({
  input: './src/index.ts',
  // Bundle private workspace types. Consumers resolve public packages themselves.
  external: id => !id.startsWith('@canonry/canonry-') && !id.startsWith('.') && !id.startsWith('\0') && !isAbsolute(id),
  onLog(level, log, handler) {
    handler(log.code === 'UNRESOLVED_IMPORT' ? 'error' : level, log)
  },
  plugins: [dts({
    dtsOnly: true,
    generator: 'tsgo',
    typecheck: true,
    tsconfig: './scripts/tsconfig.dts.json',
  })],
  output: { dir: 'dist', format: 'es', cleanDir: false },
})
