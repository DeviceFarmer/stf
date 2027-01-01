import {useEffect, useEffectEvent} from 'react'

const textFields = 'input:not([type="radio"], [type="checkbox"]), textarea, select, [contenteditable="true"]'
const otherModifiers = ['Shift', 'Control', 'Meta']

export interface AltSwitchOptions {

  /** Called with whether Alt switches right now, never while a button of the pointer is down. */
  onChange: (held: boolean) => void

  /** Keeps Alt from what is in a frame, which would otherwise miss its release. */
  exclusive?: boolean
}

/**
 * Follows Alt for as long as it is held alone. Another key makes it a shortcut, and a drag that it is pressed or
 * released in goes on as it started.
 */
export function useAltSwitch({onChange, exclusive = false}: AltSwitchOptions) {
  const change = useEffectEvent(onChange)
  const isExclusive = useEffectEvent(() => exclusive)

  useEffect(() => {
    let held = false
    let reported = false
    let pressed = false

    function report() {
      if (!pressed && held !== reported) {
        reported = held
        change(held)
      }
    }

    function release() {
      held = false
      report()
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Alt') {
        if (!otherModifiers.includes(event.key)) {
          release()
        }
        return
      }
      const target = event.target instanceof Element ? event.target : null
      const inFrame = Boolean(target?.closest('[data-entered]'))
      if (target?.matches(textFields) && !inFrame) {
        return
      }
      if (inFrame && isExclusive()) {
        event.stopPropagation()
      }

      // Some browsers go to their menu otherwise
      event.preventDefault()
      if (!event.repeat) {
        held = true
        report()
      }
    }

    function onKeyUp(event: KeyboardEvent) {
      if (event.key === 'Alt') {
        release()
      }
    }

    function onPointerDown(event: PointerEvent) {
      // Its release can get lost, such as to a menu of the system
      if (held && !event.altKey) {
        release()
      }
      pressed = true
    }

    function onPointerUp() {
      pressed = false

      // The click that follows still belongs to the drag
      setTimeout(report)
    }

    function onBlur() {
      pressed = false
      release()
    }

    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('pointerup', onPointerUp, true)
    window.addEventListener('pointercancel', onPointerUp, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('pointerup', onPointerUp, true)
      window.removeEventListener('pointercancel', onPointerUp, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [])
}
