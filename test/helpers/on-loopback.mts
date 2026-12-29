import type net from 'node:net'

// A unit listens on all interfaces, and macOS can then give it a port that another program holds
// on 127.0.0.1, where the test would reach that program instead
export function onLoopback<T extends net.Server>(server: T): T {
  const listen = server.listen as (port: number, host: string) => T
  return Object.assign(server, {
    listen: (port: number) => listen.call(server, port, '127.0.0.1')
  })
}
