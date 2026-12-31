import {IconCircle, IconMenu2, IconSquare, IconTriangle} from '@tabler/icons-react'
import {useTranslation} from '@/core/i18n'
import type {PaneProps} from '../types'
import {DeviceControlKey} from './DeviceControlKey'
import classes from './DeviceControlPanel.module.css'

/** The navigation keys of a device. An iPhone has only Home. */
export function DeviceNavKeys({device, control}: PaneProps) {
  const {t} = useTranslation()
  const ios = device.platform === 'iOS'
  return (
    <>
      {!ios && (
        <>
          <DeviceControlKey control={control} deviceKey='menu' title={t('Menu')}>
            <IconMenu2 size={18} className={classes.navMenuKey} />
          </DeviceControlKey>
          <DeviceControlKey control={control} deviceKey='back' title={t('Back')}>
            <IconTriangle size={18} style={{transform: 'rotate(-90deg)'}} />
          </DeviceControlKey>
        </>
      )}
      <DeviceControlKey control={control} deviceKey='home' title={t('Home')}>
        <IconCircle size={20} />
      </DeviceControlKey>
      {!ios && (
        <DeviceControlKey control={control} deviceKey='app_switch' title={t('App switch')}>
          <IconSquare size={17} />
        </DeviceControlKey>
      )}
    </>
  )
}
