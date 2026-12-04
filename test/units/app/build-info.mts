import fs from 'node:fs/promises'
import http from 'node:http'
import type {AddressInfo} from 'node:net'
import os from 'node:os'
import path from 'node:path'

import {expect} from 'chai'
import express from 'express'

import buildInfo from '../../../lib/units/app/middleware/build-info.js'

describe('deployed UI build endpoint', function() {
  let directory: string, server: http.Server, url: string

  function deployed(content: string | null) {
    return content === null ? Promise.resolve() :
      fs.writeFile(path.join(directory, 'build.json'), content)
  }

  function request() {
    return fetch(url)
  }

  beforeEach(async function() {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'stf-build-'))
    const app = express()
    app.get('/app/api/v1/build', buildInfo(path.join(directory, 'build.json')))
    server = http.createServer(app)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/app/api/v1/build`
  })

  afterEach(async function() {
    await new Promise(resolve => server.close(resolve))
    await fs.rm(directory, {recursive: true, force: true})
  })

  it('serves the current hash uncached and follows a rebuild in place', async function() {
    await fs.writeFile(path.join(directory, 'build.json'), JSON.stringify({hash: 'aaa111'}))
    const first = await fetch(url)
    expect(first.status).to.equal(200)
    expect(first.headers.get('cache-control')).to.equal('no-store')
    expect(await first.json()).to.deep.equal({hash: 'aaa111'})

    await fs.writeFile(path.join(directory, 'build.json'), JSON.stringify({hash: 'bbb222'}))
    expect(await (await fetch(url)).json()).to.deep.equal({hash: 'bbb222'})
  })

  for (const [label, content] of [
    ['missing', null]
    , ['not JSON', '{"hash":']
    , ['without a hash', '{"hash":""}']
    , ['JSON null', 'null']
  ] as const) {
    it('answers 404 when build.json is ' + label, async function() {
      await deployed(content)
      const response = await request()
      expect(response.status).to.equal(404)
      expect(response.headers.get('cache-control')).to.equal('no-store')
    })
  }
})
