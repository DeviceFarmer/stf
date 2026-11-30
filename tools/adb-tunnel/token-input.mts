import type {Readable, Writable} from 'node:stream'
import {terminalStyle, type TerminalOutput} from './terminal.mts'

type TerminalInput = Readable & {
  isTTY?: boolean
  isRaw?: boolean
  setRawMode?: (enabled: boolean) => unknown
}

const maxLength = 8192

export function readToken(
  input: TerminalInput = process.stdin, output: Writable & TerminalOutput = process.stderr
): Promise<string> {
  if (!input.isTTY || !input.setRawMode || input.readableEnded || input.destroyed) {
    return Promise.reject(new Error('Token login requires an interactive terminal'))
  }

  const setRawMode = input.setRawMode.bind(input)
  const wasRaw = input.isRaw === true
  const wasFlowing = input.readableFlowing === true

  return new Promise((resolve, reject) => {
    let token = ''
    let escape = ''
    let pasting = false
    let finished = false
    let prompted = false

    function finish(error?: Error) {
      if (finished) return
      finished = true
      input.off('data', receive)
      input.off('end', cancel)
      input.off('close', cancel)
      input.off('error', fail)
      output.off('error', fail)
      process.off('SIGINT', cancel)
      process.off('SIGTERM', cancel)
      try {
        if (!wasRaw) setRawMode(false)
      }
      catch {
        error ??= new Error('Could not restore terminal settings')
      }
      if (!wasFlowing) input.pause()
      try {
        if (prompted && !output.destroyed) output.write('\n')
      }
      catch {
        error ??= new Error('Could not write to the terminal')
      }
      if (error) reject(error)
      else if (!token.trim()) reject(new Error('Enter an STF access token'))
      else resolve(token.trim())
    }

    function cancel() {
      finish(new Error('Token login cancelled'))
    }

    function fail() {
      finish(new Error('Could not read an STF access token from the terminal'))
    }

    function receive(chunk: Buffer | string) {
      for (const char of chunk.toString()) {
        if (char === '\x03' || char === '\x04') {
          cancel()
          return
        }
        if ((char === '\r' || char === '\n') && !pasting) {
          finish()
          return
        }
        if (escape || char === '\x1b') {
          escape += char
          if (escape.length === 2 && char !== '[' && char !== 'O') {
            escape = ''
          }
          else if (escape.length > 2 && (/^[@-~]$/.test(char) || escape.length > 16)) {
            if (escape === '\x1b[200~') pasting = true
            if (escape === '\x1b[201~') pasting = false
            escape = ''
          }
        }
        else if (char === '\b' || char === '\x7f') {
          token = token.slice(0, -1)
        }
        else if (char >= ' ' || pasting) {
          token += char
          if (token.length > maxLength) {
            finish(new Error('STF access token is too long'))
            return
          }
        }
      }
    }

    try {
      if (!wasRaw) setRawMode(true)
      input.once('end', cancel)
      input.once('close', cancel)
      input.once('error', fail)
      output.once('error', fail)
      process.once('SIGINT', cancel)
      process.once('SIGTERM', cancel)
      prompted = true
      output.write(terminalStyle(output)('cyan', 'STF access token: '))
      input.on('data', receive)
      input.resume()
    }
    catch {
      fail()
    }
  })
}
