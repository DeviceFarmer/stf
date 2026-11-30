import assert from 'node:assert/strict'
import {PassThrough, Writable} from 'node:stream'
import {it} from 'node:test'
import {readToken} from '../token-input.mts'

function terminal({raw = false, tty = true} = {}) {
  const modes: boolean[] = []
  const input = Object.assign(new PassThrough(), {
    isTTY: tty,
    isRaw: raw,
    setRawMode(enabled: boolean) {
      modes.push(enabled)
      this.isRaw = enabled
    }
  })
  let printed = ''
  const output = new Writable({
    write(chunk, _encoding, callback) {
      printed += chunk.toString()
      callback()
    }
  })
  return {input, output, modes, printed: () => printed}
}

it('reads a token with backspace without echo and restores the terminal', async () => {
  const {input, output, modes, printed} = terminal()
  const previousSigint = process.listenerCount('SIGINT')
  const previousSigterm = process.listenerCount('SIGTERM')
  const pending = readToken(input, output)

  input.write('private-token-typoz\x7f\r')

  assert.equal(await pending, 'private-token-typo')
  assert.equal(printed(), 'STF access token: \n')
  assert.deepEqual(modes, [true, false])
  assert.equal(input.readableFlowing, false)
  for (const event of ['data', 'end', 'close', 'error']) assert.equal(input.listenerCount(event), 0)
  assert.equal(output.listenerCount('error'), 0)
  assert.equal(process.listenerCount('SIGINT'), previousSigint)
  assert.equal(process.listenerCount('SIGTERM'), previousSigterm)
})

it('handles a split bracketed paste with trailing newline and waits for Enter', async () => {
  const {input, output, modes, printed} = terminal()
  const pending = readToken(input, output)

  input.write('\x1b[20')
  input.write('0~pasted-private-token\r\n\x1b[20')
  input.write('1~')
  assert.equal(input.isRaw, true)
  input.write('\n')

  assert.equal(await pending, 'pasted-private-token')
  assert.equal(printed(), 'STF access token: \n')
  assert.deepEqual(modes, [true, false])
})

it('restores raw mode and fails without echo when Ctrl+C interrupts a token', async () => {
  const {input, output, modes, printed} = terminal()
  const pending = readToken(input, output)

  input.write('incomplete-secret\x03')

  await assert.rejects(pending, {message: 'Token login cancelled'})
  assert.equal(printed(), 'STF access token: \n')
  assert.deepEqual(modes, [true, false])
})

it('rejects incomplete input on EOF and does not disable an existing raw mode', async () => {
  const {input, output, modes, printed} = terminal({raw: true})
  const pending = readToken(input, output)

  input.end('incomplete-secret')

  await assert.rejects(pending, {message: 'Token login cancelled'})
  assert.equal(printed(), 'STF access token: \n')
  assert.deepEqual(modes, [])
  assert.equal(input.isRaw, true)
})

it('does not expose stream errors or token data and restores raw mode', async () => {
  const {input, output, modes, printed} = terminal()
  const pending = readToken(input, output)

  input.write('private-token')
  input.destroy(new Error('private-token'))

  await assert.rejects(pending, {message: 'Could not read an STF access token from the terminal'})
  assert.equal(printed(), 'STF access token: \n')
  assert.deepEqual(modes, [true, false])
})

it('rejects noninteractive input before prompting', async () => {
  const {input, output, modes, printed} = terminal({tty: false})
  await assert.rejects(readToken(input, output), /requires an interactive terminal/)
  assert.equal(printed(), '')
  assert.deepEqual(modes, [])
})
