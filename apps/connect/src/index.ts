import { readConnectEnv } from '@canonry/canonry-config'
import { createConnectServer } from './server.js'

const config = readConnectEnv(process.env)
const log = (event: object) => { process.stdout.write(JSON.stringify(event) + '\n') }
const server = createConnectServer(config, log)
server.listen(config.port, config.host, () => { log({ event: 'started', origin: config.origin }) })
// Requests already in progress finish before the process ends.
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => { server.close(() => process.exit(0)); server.closeIdleConnections() })
