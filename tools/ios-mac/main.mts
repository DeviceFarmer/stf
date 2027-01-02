import {rmSync} from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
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

// A forced exit can interrupt the cleanup of a capture or a partially unpacked IPA.
// Keep this process's files separate from other devices and earlier boot attempts.
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'stf-mac-'))
process.once('exit', () => rmSync(directory, {recursive: true, force: true}))
const runtime = new MacIosRuntime(values.udid, values.kind === 'real' ? 'real' : 'simulator', directory)
const server = createMacServer(runtime, token, stop, values['storage-url'])
const port = Number(values.port)
function stop() {
  runtime.close()
  if (!server.listening) {
    process.exit(0)
  }
  server.close()
  server.closeAllConnections()
  // Give active screen and log requests time to clean up without holding up a restart.
  setTimeout(() => process.exit(0), 2000).unref()
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
await runtime.prepare()
server.listen(port, '127.0.0.1', () => {
  process.stdout.write(`Mac iOS runtime listening on ${port} for ${values.udid}\n`)
})
