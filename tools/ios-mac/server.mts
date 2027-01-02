import {timingSafeEqual, randomUUID} from 'node:crypto'
import fsp from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import {MacIosRuntime} from './runtime.mts'

interface InstallJob {
  id: string
  state: string
  settled: boolean
  progress: number | null
  manifest: null
  error: string | null
  outcomeUncertain: boolean
  launchError: boolean
  lease: string
}

function coordinate(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error('Expected a number between 0 and 1')
  }
  return value
}

function point(value: unknown): {x: number, y: number} {
  if (!value || typeof value !== 'object' || !('x' in value) || !('y' in value)) {
    throw new Error('Expected coordinates')
  }
  return {x: coordinate((value as {x: unknown}).x), y: coordinate((value as {y: unknown}).y)}
}

async function readBody(req: http.IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(chunk as Buffer)
  }
  return JSON.parse(Buffer.concat(chunks).toString() || '{}') as Record<string, unknown>
}

export function createMacServer(runtime: MacIosRuntime, token: string, stop: () => void, storageUrl?: string) {
  const expected = Buffer.from('Bearer ' + token)
  const jobs = new Map<string, InstallJob>()

  return http.createServer({requestTimeout: 0}, async(req, res) => {
    const json = (status: number, value: unknown) => {
      res.writeHead(status, {'Content-Type': 'application/json'})
      res.end(JSON.stringify(value))
    }
    const received = Buffer.from(req.headers.authorization || '')
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      json(401, {error: 'unauthorized'})
      return
    }
    const route = req.method + ' ' + req.url
    try {
      if (route === 'GET /health') {
        json(200, {status: 'running'})
        return
      }
      if (route === 'GET /device') {
        json(200, runtime.snapshot())
        return
      }
      if (route === 'POST /automation') {
        json(200, {active: false})
        return
      }
      if (runtime.state !== 'ready' && route !== 'GET /device') {
        json(503, {error: 'device_not_ready', state: runtime.state})
        return
      }
      if (route === 'GET /screenshot') {
        const image = await runtime.screenshot('png')
        res.writeHead(200, {'Content-Type': 'image/png'})
        res.end(image)
        return
      }
      if (route === 'GET /screen') {
        res.writeHead(200, {
          'Content-Type': 'multipart/x-mixed-replace; boundary=frame'
        , 'Cache-Control': 'no-store'
        })
        let closed = false
        req.on('close', () => {
          closed = true
        })
        while (!closed && !res.writableEnded) {
          const {image, rotation} = await runtime.capture('jpeg')
          res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${image.length}\r\n` +
            `X-STF-Rotation: ${rotation}\r\n\r\n`)
          res.write(image)
          res.write('\r\n')
          await new Promise(resolve => setTimeout(resolve, 250))
        }
        res.end()
        return
      }
      if (route === 'GET /logs') {
        const abort = new AbortController()
        res.on('close', () => abort.abort())
        res.writeHead(200, {'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store'})
        // Send the headers now: the bridge gives up on a response without them after 15 s.
        res.flushHeaders()
        await runtime.logs(abort.signal, entry => res.write(JSON.stringify(entry) + '\n'))
        res.end()
        return
      }
      if (req.method === 'POST' && req.url?.startsWith('/installations/')) {
        const input = await readBody(req)
        if (req.url === '/installations/start') {
          const id = String(input.id || randomUUID())
          const job: InstallJob = {
            id, state: 'downloading', settled: false, progress: 10, manifest: null
          , error: null, outcomeUncertain: false, launchError: false, lease: String(input.lease || '')
          }
          jobs.set(id, job)
          json(200, job)
          void installJob(job, input, runtime, storageUrl).catch(error => {
            job.state = 'failed'
            job.settled = true
            job.error = error instanceof Error ? error.message : String(error)
          })
          return
        }
        if (req.url === '/installations/status') {
          const job = input.id ? jobs.get(String(input.id)) : [...jobs.values()].at(-1)
          json(200, job || null)
          return
        }
        if (req.url === '/installations/keepalive') {
          json(200, {ok: true})
          return
        }
        if (req.url === '/installations/cancel') {
          const job = jobs.get(String(input.id || ''))
          if (job && !job.settled) {
            job.state = 'canceled'
            job.settled = true
          }
          json(200, job || {id: input.id, settled: true, state: 'canceled'})
          return
        }
      }
      if (req.method !== 'POST') {
        json(404, {error: 'not_found'})
        return
      }
      const input = await readBody(req)
      switch (req.url) {
      case '/tap':
        await runtime.tap(coordinate(input.x), coordinate(input.y))
        break
      case '/swipe':
        await runtime.swipe(point(input.from), point(input.to), Number(input.durationMs || 300))
        break
      case '/text':
        await runtime.text(String(input.text || ''))
        break
      case '/home':
        await runtime.home()
        break
      case '/lock':
        json(200, await runtime.lock())
        return
      case '/unlock':
        json(200, await runtime.unlock())
        return
      case '/shake':
        await runtime.shake()
        break
      case '/rotate':
        json(200, await runtime.rotate(Number(input.rotation)))
        return
      case '/source':
        json(200, await runtime.source())
        return
      case '/power': {
        const result = await runtime.power(input.action === 'shutdown' ? 'shutdown' : 'reboot')
        if (runtime.kind === 'real' && result.action === 'reboot') {
          // stf local restarts just this device's runtime until HID and screenshots work again.
          // Let the reply go out first, unless the caller disconnected while devicectl ran.
          if (res.destroyed) {
            stop()
            return
          }
          res.once('close', stop)
        }
        json(200, result)
        return
      }
      default:
        json(404, {error: 'not_found'})
        return
      }
      json(200, {success: true})
    }
    catch (error) {
      if (!res.headersSent) {
        json(502, {error: error instanceof Error ? error.message : String(error)})
      }
      else {
        res.destroy()
      }
    }
  })
}

async function installJob(
  job: InstallJob, input: Record<string, unknown>, runtime: MacIosRuntime, storageUrl?: string
) {
  if (!storageUrl) {
    throw new Error('IOS_INSTALL_STORAGE_REQUIRED')
  }
  const artifact = input.artifact as {id?: string, name?: string} | undefined
  if (!artifact?.id || !artifact.name) {
    throw new Error('IOS_INSTALL_INVALID_REQUEST')
  }
  // The job id comes from the client, so it must not name the file.
  const directory = await fsp.mkdtemp(path.join(runtime.directory, 'stf-mac-install-'))
  const dest = path.join(directory, 'app.ipa')
  try {
    const url = new URL(`/s/blob/${artifact.id}/${artifact.name}`, storageUrl)
    const response = await fetch(url, {signal: runtime.signal})
    if (!response.ok) {
      throw new Error('Unable to download install artifact')
    }
    await fsp.writeFile(dest, Buffer.from(await response.arrayBuffer()), {signal: runtime.signal})
    job.state = 'installing_app'
    job.progress = 70
    await runtime.install(dest)
    job.state = 'installed'
    job.progress = 100
    job.settled = true
  }
  finally {
    await fsp.rm(directory, {recursive: true, force: true})
  }
}
