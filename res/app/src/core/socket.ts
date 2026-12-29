import {useEffect, useRef, useSyncExternalStore} from 'react'
import {io, type Socket} from 'socket.io-client'
import {appState} from './app-state'

let instance: Socket | null = null

export function getSocket(): Socket {
  if (!instance) {
    instance = io(appState.config.websocketUrl || '', {
      reconnection: true
      , reconnectionAttempts: Infinity
      , reconnectionDelay: 1000
      , reconnectionDelayMax: 5000
      , randomizationFactor: 0.5
      , transports: ['websocket']
    })
  }
  return instance
}

export function emit(event: string, ...args: unknown[]): void {
  getSocket().emit(event, ...args)
}

export function onSocket(event: string, handler: (...args: any[]) => void): () => void {
  const socket = getSocket()
  socket.on(event, handler)
  return () => {
    socket.off(event, handler)
  }
}

export function useSocketEvent(event: string, handler: (...args: any[]) => void): void {
  const ref = useRef(handler)
  ref.current = handler

  useEffect(() => onSocket(event, (...args: any[]) => ref.current(...args)), [event])
}

function subscribeConnection(listener: () => void): () => void {
  const unsubscribers = [onSocket('connect', listener), onSocket('disconnect', listener)]
  return () => unsubscribers.forEach((unsubscribe) => unsubscribe())
}

export function useSocketConnected(): boolean {
  return useSyncExternalStore(subscribeConnection, () => getSocket().connected)
}
