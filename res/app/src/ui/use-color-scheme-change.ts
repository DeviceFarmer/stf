import {flushSync} from 'react-dom'
import {useReducedMotion} from '@mantine/hooks'
import './ColorSchemeToggle.css'

/** Runs a change of the colour scheme with its animation, unless the user prefers less motion. */
export function useColorSchemeChange(): (update: () => void) => void {
  const reducedMotion = useReducedMotion(undefined, {getInitialValueInEffect: false})

  return (update) => {
    if (reducedMotion || typeof document.startViewTransition !== 'function') {
      update()
      return
    }

    const updateSnapshot = () => flushSync(update)
    const transition = globalThis.CSS?.supports('selector(:active-view-transition-type(stf-color-scheme))') ?
      document.startViewTransition({update: updateSnapshot, types: ['stf-color-scheme']}) :
      document.startViewTransition(updateSnapshot)
    // Starting another transition can skip the previous animation.
    transition.ready.catch(() => undefined)
  }
}
