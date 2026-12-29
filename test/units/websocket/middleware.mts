import {createHmac} from 'node:crypto'

import {expect} from 'chai'

import {importFresh, mockModule} from '../../helpers/module-mock.mts'
import cookieSession from '../../../lib/units/websocket/middleware/cookie-session.js'

type Middleware = (socket: object, next: (err?: Error) => void) => unknown

const user = {email: 'me@example.test'}
const restore = mockModule(new URL('../../../lib/db/api.js', import.meta.url), {default: {
  loadUser: async(email: string) => email === user.email ? user : null
}})
let auth: Middleware
try {
  auth = (await importFresh(new URL('../../../lib/units/websocket/middleware/auth.js'
  , import.meta.url))).default
}
finally {
  restore()
}

const sign = (value: string, key: string) =>
  '; ssid.sig=' + createHmac('sha1', key).update(value).digest('base64url')

describe('websocket login', function() {
  const secret = 'secret'

  async function connect(cookie?: string) {
    const request: {headers: object, connection: object, user?: object} =
      {headers: {cookie}, connection: {}}
    const run = (middleware: Middleware) => new Promise<Error | null>(resolve =>
      middleware({request}, err => resolve(err || null)))
    const err = await run(cookieSession({name: 'ssid', keys: [secret]}) as Middleware) ||
      await run(auth)
    return {message: err && err.message, user: request.user}
  }

  function signed(session: object, key = secret) {
    const value = 'ssid=' + Buffer.from(JSON.stringify(session)).toString('base64')
    return value + sign(value, key)
  }

  it('should accept a signed session', async function() {
    expect(await connect(signed({jwt: user}))).to.eql({message: null, user})
  })

  it('should refuse a session signed with another secret', async function() {
    expect((await connect(signed({jwt: user}, 'old secret'))).message)
      .to.equal('Missing authorization token')
  })

  ;[undefined, '', 'ssid=abc', 'ssid=abc; ssid.sig=bad', signed([]), signed({jwt: null})
  , 'ssid=%%%' + sign('ssid=%%%', secret)].forEach(function(cookie) {
    it('should refuse the cookie ' + cookie, async function() {
      const {message, user: loggedIn} = await connect(cookie)
      expect(message).to.equal('Missing authorization token')
      expect(loggedIn).to.equal(undefined)
    })
  })

  it('should refuse the client when the session cannot be read', async function() {
    const request = {get session() {
      throw new Error('unreadable')
    }}
    const err = await new Promise<Error | undefined>(resolve => auth({request}, resolve))
    expect(err!.message).to.equal('unreadable')
  })
})
