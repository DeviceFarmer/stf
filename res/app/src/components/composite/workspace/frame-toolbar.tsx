import type {ComponentProps} from 'react'
import {createPortal} from 'react-dom'
import {Transition} from '@mantine/core'
import {useReducedMotion} from '@mantine/hooks'
import {useFrame} from './frame-context'
import {Toolbar} from './toolbar'
import classes from './frame-toolbar.module.css'

const enterTime = 260
const exitTime = 120

const appear = {
  in: {opacity: 1, scale: '1'}
  , out: {opacity: 0, scale: '0.92'}
  , transitionProperty: 'opacity, scale'
}

export interface FrameToolbarProps extends Omit<ComponentProps<typeof Toolbar>, 'position' | 'orientation'> {
  side: 'bottom' | 'right'
}

/** Tools next to the frame whose content it is part of, for as long as that is entered. They come up one by one. */
export function FrameToolbar({side, className, children, ...props}: FrameToolbarProps) {
  const {entered, overlay} = useFrame()
  const reducedMotion = useReducedMotion()
  if (!overlay) {
    return null
  }
  return createPortal(
    <Transition mounted={entered} transition={appear} duration={reducedMotion ? 0 : enterTime}
      exitDuration={reducedMotion ? 0 : exitTime}>
      {(style) => (
        // The keyboard stays with the content
        <div className={classes.slot} data-side={side} inert={!entered} onMouseDown={(event) => event.preventDefault()}>
          <Toolbar {...props} position='static' orientation={side === 'right' ? 'vertical' : 'horizontal'}
            className={className ? `${classes.toolbar} ${className}` : classes.toolbar!} style={style}>
            {children}
          </Toolbar>
        </div>
      )}
    </Transition>
    , overlay
  )
}
