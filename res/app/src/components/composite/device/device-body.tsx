import type {CSSProperties, ReactNode} from 'react'
import {artUrl, colorOf, type LibraryBody} from '@/core/device-bodies/bodies'
import type {BodyLayout} from '@/core/device-bodies/layout'
import classes from './device-body.module.css'

export interface DeviceBodyProps {
  body: LibraryBody

  /** Where its screen is, for the way the device is turned. */
  layout: BodyLayout

  /** One of its colors, or else the first one. */
  color?: string | null
  children: ReactNode
}

const percent = (part: number) => `${part * 100}%`
const place = ({x, y, width, height}: BodyLayout['hole']) => (
  {left: percent(x), top: percent(y), width: percent(width), height: percent(height)})

/** A body of the library around a screen. It fills its parent, which has the shape of the layout. */
export function DeviceBody({body, layout, color = null, children}: DeviceBodyProps) {
  const {screen, radius, over, mask} = body
  const {turns} = layout
  const corners = radius ? [percent(radius / screen.width), percent(radius / screen.height)] : ['0', '0']
  const style = {
    '--turn': `${turns * -90}deg`
    , '--turn-back': `${turns * 90}deg`
    , ...(mask ? {'--mask': `url("${artUrl(mask)}")`} : {})
  } as CSSProperties
  const art = (
    <div className={classes.turned} aria-hidden='true'>
      <img className={classes.art} src={artUrl(colorOf(body, color).art)} alt='' draggable={false} />
    </div>
  )
  const content = <div className={classes.screen} style={place(layout.screen)}>{children}</div>

  return (
    <div className={classes.root} style={style} data-sideways={turns % 2 ? true : undefined}>
      {!over && art}
      <div className={classes.hole} style={{
        ...place(layout.hole), borderRadius: (turns % 2 ? [...corners].reverse() : corners).join(' / ')
      }}>
        {mask ? (
          <div className={`${classes.turned} ${classes.masked}`}>
            <div className={classes.back}>{content}</div>
          </div>
        ) : content}
      </div>
      {over && art}
    </div>
  )
}
