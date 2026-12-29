import {test, expect} from '@playwright/test'
import type {APIRequestContext} from '@playwright/test'
import * as h from './helpers.ts'

const METRICS = '/api/v1/metrics'
const SAMPLE = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{(?:[a-zA-Z_]\w*="(?:[^"\\\n]|\\.)*",?)*\})? (\S+)$/

// Prometheus sends an access token, not a session
async function createToken(request: APIRequestContext) {
  const response = await request.post('/api/v1/user/accessTokens?title=device-less-metrics')
  expect(response.status(), await response.text()).toBe(201)
  const {token} = await response.json() as {token: {id: string}}
  return token.id
}

// Every sample by its name and labels. A line that is no sample or comment fails the check, and
// so does a sample of a metric without a TYPE line before it.
function parse(text: string) {
  const samples = new Map<string, number>()
  const types = new Map<string, string>()
  expect(text.endsWith('\n'), 'the last line ends with a line feed').toBe(true)
  for (const line of text.split('\n').filter(Boolean)) {
    const type = /^# TYPE (\S+) (counter|gauge|histogram|summary|untyped)$/.exec(line)
    if (type) {
      types.set(type[1]!, type[2]!)
    }
    else if (!line.startsWith('# HELP ')) {
      const sample = SAMPLE.exec(line)
      expect(sample, 'not in the Prometheus text format: ' + line).toBeTruthy()
      const [, name, labels, value] = sample!
      const family = name!.replace(/_(bucket|sum|count)$/, '')
      expect(types.has(name!) || types.has(family), 'no TYPE line for ' + name).toBe(true)
      // prom-client writes "Nan", and Prometheus reads it in any case
      expect(/^(nan|[+-]?inf)$/i.test(value!) || Number.isFinite(Number(value)), line).toBe(true)
      samples.set(name! + (labels || ''), Number(value))
    }
  }
  return samples
}

test('metrics are in the Prometheus format and only for administrators',
  async function({playwright, baseURL}) {
    const tokens: string[] = []
    const contexts: APIRequestContext[] = []
    const anonymous = await playwright.request.newContext({baseURL: baseURL!})
    const scrape = (token: string) =>
      anonymous.get(METRICS, {headers: {Authorization: 'Bearer ' + token}})

    try {
      for (const user of [h.ADMIN, h.USER]) {
        const context = await playwright.request.newContext({baseURL: baseURL!})
        contexts.push(context)
        await h.signIn(context, user)
        tokens.push(await createToken(context))
      }
      const {devices} = await h.fakeDevices(contexts[0]!)
      const response = await scrape(tokens[0]!)
      expect(response.status()).toBe(200)
      expect(response.headers()['content-type']).toMatch(/^text\/plain; version=0\.0\.4/)

      const samples = parse(await response.text())
      expect(samples.get('stf_devices_total{app="stf"}')).toBe(devices.length)
      expect(samples.get('stf_devices_by_state{state="absent",app="stf"}'))
        .toBe(devices.filter(device => !device.present).length)

      expect((await scrape(tokens[1]!)).status(), 'token of a user').toBe(403)
      expect((await contexts[1]!.get(METRICS)).status(), 'session of a user').toBe(403)
      expect((await anonymous.get(METRICS)).status(), 'nobody signed in').toBe(401)
    }
    finally {
      for (const [index, token] of tokens.entries()) {
        await contexts[index]!.delete('/api/v1/user/accessTokens/' + token)
      }
      await Promise.all([anonymous, ...contexts].map(context => context.dispose()))
    }
  })
