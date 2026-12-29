import events from 'events'
import type {numbered} from '../wire/ordered.js'
import zmq from 'zeromq/v5-compat.js'
import type {TrustedIssuerVerifier} from '../units/api/trusted-issuers/verifier.js'

declare global {
  namespace Express {
    interface ApiRequestOptions {
      push: zmq.Socket
      sub: zmq.Socket
      pushdev: zmq.Socket
      subdev: zmq.Socket
      channelRouter: events.EventEmitter
      secret: string
      // Sends commands that a device has to run in this order
      commands: Pick<ReturnType<typeof numbered>, 'send'>
      // Aborts when the unit is about to stop
      stopping: AbortSignal
      storageUrl?: string | undefined
      automationLeaseAccounts?: readonly string[]
      // Set when --trusted-issuers-config is given.
      trustedIssuers?: TrustedIssuerVerifier | undefined
    }

    interface Request {
      options?: ApiRequestOptions
    }

    interface User {
      email?: string
    }
  }
}
