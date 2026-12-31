import {useState} from 'react'
import sortBy from 'lodash/sortBy'
import {useDevices} from '@/core/devices/store'
import type {Device} from '@/core/devices/types'

export interface CanvasDevices {
  devices: Device[]
  hidden: string[]
  onReorder: (serials: string[]) => void
  onToggleHidden: (serial: string) => void
  onShowAll: () => void
}

/** The user's devices, with their order and visibility on the canvas. */
// TODO: Sync the order and the visibility with the backend, along with the rest of the canvas.
// For now a reload forgets them.
export function useCanvasDevices(): CanvasDevices {
  const {devices} = useDevices()
  const [order, setOrder] = useState<string[]>([])
  const [hidden, setHidden] = useState<string[]>([])

  function onToggleHidden(serial: string) {
    setHidden(hidden.includes(serial) ? hidden.filter((other) => other !== serial) : [...hidden, serial])
  }

  return {
    // A device that was never moved comes last
    devices: sortBy(devices, ({serial}) => (order.includes(serial) ? order.indexOf(serial) : Infinity))
    , hidden
    , onReorder: setOrder
    , onToggleHidden
    , onShowAll: () => setHidden([])
  }
}
