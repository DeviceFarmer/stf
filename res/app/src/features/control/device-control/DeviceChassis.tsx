import type {CSSProperties, ReactNode} from 'react'
import {isIpad} from '@/core/devices/ipad'
import type {Device} from '@/core/devices/types'
import classes from './DeviceChassis.module.css'

/** The bodies that are drawn here, for any device of that kind. */
export type GenericBody = 'android' | 'iphone' | 'ipad'

/** The one that fits the device. */
export function genericBodyOf(device: Device): GenericBody {
  if (device.platform !== 'iOS') {
    return 'android'
  }
  return isIpad(device) ? 'ipad' : 'iphone'
}

/** The body of an iPhone or iPad around its screen. An Android screen draws its own edge. */
export function DeviceChassis({device, body = genericBodyOf(device), children}: {
  device: Device
  body?: GenericBody
  children: ReactNode
}) {
  if (body === 'android') {
    return children
  }
  const rotation = device.display?.rotation
  const ipad = body === 'ipad'
  const className = [
    classes.iphoneChassis
  , ipad ? classes.ipadChassis : ''
  , rotation === 90 || rotation === 270 ? classes.iphoneLandscape : ''
  , rotation === 270 ? classes.iphoneLandscapeRight : ''
  ].join(' ')
  // The record keeps the size of the upright panel.
  const panel = device.display
  const style = panel?.width && panel.height ?
    {'--panel-width': panel.width, '--panel-height': panel.height} as CSSProperties : undefined
  return (
    <div className={className} style={style}>
      {!ipad && <>
        <span className={`${classes.iphoneButton} ${classes.iphoneSilent}`} aria-hidden='true' />
        <span className={`${classes.iphoneButton} ${classes.iphoneVolUp}`} aria-hidden='true' />
        <span className={`${classes.iphoneButton} ${classes.iphoneVolDown}`} aria-hidden='true' />
        <span className={`${classes.iphoneButton} ${classes.iphonePower}`} aria-hidden='true' />
      </>}
      <div className={classes.iphoneScreen}>{children}</div>
    </div>
  )
}
