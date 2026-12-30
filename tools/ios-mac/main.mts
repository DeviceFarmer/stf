import fs from 'node:fs/promises'
import {parseArgs} from 'node:util'
import {MacIosRuntime} from './runtime.mts'
import {createMacServer} from './server.mts'

const {values} = parseArgs({options: {
  udid: {type: 'string'}
, kind: {type: 'string', default: 'simulator'}
, port: {type: 'string', default: '7400'}
, 'token-file': {type: 'string'}
, 'storage-url': {type: 'string'}
}})

if (!values.udid || !values['token-file']) {
  throw new Error('Usage: node tools/ios-mac/main.mts --udid UDID --token-file FILE [--port 7400]')
}

const token = (await fs.readFile(values['token-file'], 'utf8')).trim()
if (token.length < 32) {
  throw new Error('The prototype token must contain at least 32 characters')
}

const runtime = new MacIosRuntime(values.udid, values.kind === 'real' ? 'real' : 'simulator')
await runtime.prepare()
const server = createMacServer(runtime, token, stop, values['storage-url'])
const port = Number(values.port)
function stop() {
  server.close()
  server.closeAllConnections()
  runtime.close()
  // Give active screen and log requests time to clean up without holding up a restart.
  setTimeout(() => process.exit(0), 2000).unref()
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
server.listen(port, '127.0.0.1', () => {
  process.stdout.write(`Mac iOS runtime listening on ${port} for ${values.udid}\n`)
})
