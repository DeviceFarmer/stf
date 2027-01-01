import {useEffect, useRef, type PointerEvent} from 'react'
import {Tooltip} from '@mantine/core'
import '@/components/ui/tokens.css'
import type {ButtonKind, LibraryBody} from '@/core/device-bodies/bodies'
import {buttonAreas, type BodyLayout, type ButtonArea} from '@/core/device-bodies/layout'
import classes from './device-buttons.module.css'

export interface DeviceButtonAction {
  label: string
  onDown?: () => void
  onUp?: () => void
}

export interface DeviceButtonsProps {
  body: LibraryBody

  /** Where things are, for the way the device is turned. */
  layout: BodyLayout

  /** What the buttons do. One without an action is only a part of the picture. */
  actions: Partial<Record<ButtonKind, DeviceButtonAction>>
}

const percent = (part: number) => `${part * 100}%`

function DeviceButton({side, box, action}: Pick<ButtonArea, 'side' | 'box'> & {action: DeviceButtonAction}) {
  const pressed = useRef(false)
  const latest = useRef(action)
  useEffect(() => {
    latest.current = action
  })

  function release() {
    if (pressed.current) {
      pressed.current = false
      latest.current.onUp?.()
    }
  }

  // The device must not go on with a button that is gone
  useEffect(() => release, [])

  function press(event: PointerEvent<HTMLButtonElement>) {
    if (event.button === 0) {
      // Comes up where the button went down, also if the pointer has left it
      event.currentTarget.setPointerCapture(event.pointerId)
      pressed.current = true
      action.onDown?.()
    }
  }

  return (
    <Tooltip label={action.label} position={side === 'front' ? 'top' : side} openDelay={400}>
      <button
        type='button'
        className={classes.button}
        style={{left: percent(box.x), top: percent(box.y), width: percent(box.width), height: percent(box.height)}}
        data-side={side}
        aria-label={action.label}
        // The keyboard stays with the screen
        tabIndex={-1}
        onMouseDown={(event) => event.preventDefault()}
        onPointerDown={press}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
        onContextMenu={(event) => event.preventDefault()}
        onClick={({detail}) => {
          // A screen reader clicks without a press
          if (detail === 0) {
            action.onDown?.()
            action.onUp?.()
          }
        }}
      />
    </Tooltip>
  )
}

/** Makes the buttons in the picture of a body work. It goes over a DeviceBody of the same size. */
export function DeviceButtons({body, layout, actions}: DeviceButtonsProps) {
  return (
    <div className={classes.root} data-device-buttons>
      {buttonAreas(body, layout).map(({kind, side, box}) => {
        const action = actions[kind]
        return action && <DeviceButton key={kind} side={side} box={box} action={action} />
      })}
    </div>
  )
}
