// Source hosts run TypeScript. The installed JS worker needs no loader.
import { register } from 'tsx/esm/api'
register()
await import('./visibility-report-worker.ts')
