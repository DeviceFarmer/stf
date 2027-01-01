import {useLayoutEffect, useRef, useState} from 'react'
import {useAltSwitch} from '@/components/composite/workspace/use-alt-switch'

export type CanvasTool = 'select' | 'touch' | 'section'

const swapped = {select: 'touch', touch: 'select'} as const

/** What Alt goes back to when it is released. */
interface Held {
  entered: string | null
  focus: Element | null
}

/** The tool of the canvas, and the device that is entered. Alt switches between selecting and touching while held. */
export function useCanvasTools() {
  const [chosen, setChosen] = useState<CanvasTool>('select')
  const [entered, setEntered] = useState<string | null>(null)
  const [held, setHeld] = useState<Held | null>(null)
  const tool = held && chosen !== 'section' ? swapped[chosen] : chosen

  function choose(next: CanvasTool) {
    setChosen(next)
    setHeld(null)
    if (next !== chosen) {
      setEntered(null)
    }
  }

  useAltSwitch({
    exclusive: chosen === 'touch'
    , onChange: (holds) => {
      if (holds) {
        setHeld({entered, focus: document.activeElement})
        if (chosen === 'touch') {
          setEntered(null)
        }
      }
      else if (held) {
        setHeld(null)
        setEntered(held.entered)
      }
    }
  })

  // The keyboard of a device that could not be used for a moment goes on with it
  const focus = useRef<Element | null>(null)
  useLayoutEffect(() => {
    if (held) {
      focus.current = held.focus
    }
    else if (focus.current) {
      if (document.activeElement === document.body && focus.current instanceof HTMLElement) {
        focus.current.focus({preventScroll: true})
      }
      focus.current = null
    }
  }, [held])

  return {
    tool
    , choose
    , entered
    , setEntered

    /** Whether Alt pinches on a device, which it can't do while it stands for the touch tool. */
    , altPinches: (id: string) => !held || held.entered === id
  }
}
