import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import {syncBuiltinESMExports} from 'node:module'
import {mock} from 'node:test'
import {realHid} from '../../real-hid.mts'

// Report the port the OS chose without closing and rebinding a temporary listener.
const createServer = http.createServer
mock.method(http, 'createServer', (...args: Parameters<typeof createServer>) => {
  const server = createServer(...args)
  server.once('listening', () => process.send?.(server.address()))
  return server
})

mock.method(globalThis, 'fetch', async() => new Response('test IPA'))
let captures = 0
mock.method(childProcess, 'execFile', (
  command: string, args: string[], options: {signal?: AbortSignal}, done: (error: null, out: string, err: string) => void
) => {
  // Pretend these commands stay alive through cancellation, up to main's forced exit.
  function stall(operation: string) {
    process.send?.(operation)
    process.once('exit', () => assert.ok(options.signal?.aborted))
    setTimeout(() => assert.fail('Runtime did not exit'), 6000)
  }
  if (command === 'unzip') {
    assert.equal(fs.readFileSync(args[1]!, 'utf8'), 'test IPA')
    return stall('unzip')
  }
  assert.equal(command, 'xcrun')
  assert.deepEqual(args.slice(0, 2), ['devicectl', 'device'])
  const value = (flag: string) => args[args.indexOf(flag) + 1]!
  if (args[2] === 'info') {
    fs.writeFileSync(value('--json-output'), JSON.stringify({result: {properties: {}, passcodeRequired: false}}))
  }
  else if (args[2] === 'capture') {
    fs.writeFileSync(value('--destination'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB', 'base64'))
    if (++captures > 1) {
      return stall('capture')
    }
  }
  else {
    assert.equal(args[2], 'reboot')
    fs.writeFileSync('rebooted', value('--device'), {flag: 'wx'})
  }
  done(null, '', '')
})
syncBuiltinESMExports()

// Keep the real HID bridge and its child-process lifecycle, replacing only the Python program.
realHid.launch = () => childProcess.spawn(process.execPath, ['-e', `
  console.log('ready')
  require('node:readline').createInterface({input: process.stdin}).on('line', () => {
    console.log('ok {"id":"main","rotation":0}')
  })
`])
