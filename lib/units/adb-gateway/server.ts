import lifecycle from '../../util/lifecycle.js'
import logger from '../../util/logger.js'
import {StfAccess} from './access.js'
import {createGateway} from './gateway.js'
import {limits, parseListen, resolveSettings, type GatewayUnitOptions} from './settings.js'

export default async function(options: GatewayUnitOptions) {
  const log = logger.createLogger('adb-gateway')
  const settings = await resolveSettings(options)
  const {host, port} = parseListen(options.listen)
  const access = new StfAccess({
    stfUrl: settings.stfUrl
  , providers: settings.providers
  , allowHttpStfUrl: settings.allowHttpStfUrl
  })
  const gateway = createGateway({
    access
  , publicUrl: settings.publicUrl
  , internalToken: options.internalToken ?? ''
  , ...limits(settings)
  })
  await new Promise<void>((resolve, reject) => {
    gateway.server.once('error', reject)
    gateway.server.listen(port, host, resolve)
  })
  log.info('ADB gateway listening on %s:%d for providers %s'
  , host, port, Object.keys(settings.providers).join(', '))
  lifecycle.observe(() => gateway.close())
  return gateway
}
