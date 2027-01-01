import {createContext, useContext} from 'react'

export interface FrameContextValue {
  entered: boolean

  /** Whether the pointer reaches the content, which the touch tool allows without entering. */
  open: boolean

  /** Holds what belongs to the frame, but is over the contents of all of them. */
  overlay: HTMLElement | null
}

export const FrameContext = createContext<FrameContextValue>({entered: false, open: false, overlay: null})

export const useFrame = () => useContext(FrameContext)
