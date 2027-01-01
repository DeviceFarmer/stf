import {useEffect, useState} from 'react'

/** The value, or while a button of the pointer is down the one from before that. */
export function useWhenReleased<T>(value: T): T {
  const [pressed, setPressed] = useState(false)
  const [settled, setSettled] = useState(value)
  if (!pressed && settled !== value) {
    setSettled(value)
  }

  useEffect(() => {
    const press = () => setPressed(true)
    const release = () => setPressed(false)

    // The canvas stops some of these events, so they are caught on their way in
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', release, true)
    return () => {
      window.removeEventListener('pointerdown', press, true)
      window.removeEventListener('pointerup', release, true)
      window.removeEventListener('pointercancel', release, true)
    }
  }, [])

  return pressed ? settled : value
}
