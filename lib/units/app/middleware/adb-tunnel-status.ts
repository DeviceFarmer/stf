import type {RequestHandler} from 'express'
import dbapi from '../../../db/api.js'
import type {UserDocument} from '../../../types/stf.js'
import wire from '../../../wire/index.js'

interface ActiveReservation {
  ownerEmail: string
  reservationId: string
}

export default function adbTunnelStatus(
  gatewayOrigin: string
, gatewayToken: string
): RequestHandler {
  const origin = URL.parse(gatewayOrigin)
  if (!origin || !['http:', 'https:'].includes(origin.protocol) || origin.username ||
      origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('STF_ADB_TUNNEL_GATEWAY_URL must be the private gateway HTTP or HTTPS origin')
  }
  const url = new URL('/internal/v1/active', origin)

  return async function(req, res) {
    res.set('Cache-Control', 'no-store')
    const user = req.user as UserDocument | undefined
    if (!user?.groups) {
      res.sendStatus(403)
      return
    }

    try {
      const response = await fetch(url, {
        headers: {Accept: 'application/json', Authorization: `Bearer ${gatewayToken}`}
        , credentials: 'omit'
        , redirect: 'error'
        , signal: AbortSignal.timeout(1500)
      })
      if (!response.ok) {
        await response.body?.cancel()
        res.sendStatus(502)
        return
      }
      const snapshot = await response.json() as {devices?: unknown} | null
      if (!Array.isArray(snapshot?.devices)) {
        res.sendStatus(502)
        return
      }
      const active = new Map<string, ActiveReservation[]>()
      for (const entry of snapshot.devices) {
        if (typeof entry?.serial !== 'string' || typeof entry.ownerEmail !== 'string' ||
            (typeof entry.reservationId !== 'undefined' &&
              typeof entry.reservationId !== 'string')) {
          res.sendStatus(502)
          return
        }
        if (entry.reservationId) {
          const reservations = active.get(entry.serial) ?? []
          reservations.push({ownerEmail: entry.ownerEmail, reservationId: entry.reservationId})
          active.set(entry.serial, reservations)
        }
      }

      const devices = active.size ?
        await dbapi.loadAdbTunnelStatusDevices(user.groups.subscribed, [...active.keys()]) : []
      res.json({devices: devices.flatMap(device => {
        const owner = device.owner
        return device.platform === 'Android' && device.present && device.ready &&
          device.status === wire.DeviceStatus.ONLINE && owner?.reservationId &&
          active.get(device.serial)?.some(reservation => reservation.ownerEmail === owner.email &&
            reservation.reservationId === owner.reservationId) ?
          [{serial: device.serial, reservationId: owner.reservationId}] : []
      })})
    }
    catch {
      res.sendStatus(502)
    }
  }
}
