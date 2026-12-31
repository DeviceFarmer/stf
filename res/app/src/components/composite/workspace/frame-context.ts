import {createContext, useContext} from 'react'

export interface FrameContextValue {
  entered: boolean

  /** Holds what belongs to the frame, but is over the contents of all of them. */
  overlay: HTMLElement | null
}

export const FrameContext = createContext<FrameContextValue>({entered: false, overlay: null})

export const useFrame = () => useContext(FrameContext)
