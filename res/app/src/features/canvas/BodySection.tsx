import orderBy from 'lodash/orderBy'
import {
  IconBrandAndroid
  , IconDeviceIpad
  , IconDeviceLaptop
  , IconDeviceMobile
  , IconDeviceTablet
  , IconDeviceTv
} from '@tabler/icons-react'
import {BodyFields} from '@/components/composite/workspace/body-fields'
import {PanelSection} from '@/components/composite/workspace/panel-section'
import type {SelectOption} from '@/components/ui/select'
import {colorLabel, colorOf, libraryBodies, libraryBody, type CameraKind} from '@/core/device-bodies/bodies'
import type {CameraChoice, CameraPosition} from '@/core/device-bodies/camera'
import type {Device} from '@/core/devices/types'
import {useTranslation} from '@/core/i18n'
import {fittingBody} from './device-body'

const icons = {phone: IconDeviceMobile, tablet: IconDeviceTablet, laptop: IconDeviceLaptop, tv: IconDeviceTv}
const types = Object.keys(icons)

const generic = [
  {value: 'android', name: 'Android', icon: <IconBrandAndroid />}
  , {value: 'iphone', name: 'iPhone', icon: <IconDeviceMobile />}
  , {value: 'ipad', name: 'iPad', icon: <IconDeviceIpad />}
]

// By brand, with the phones first and the newest of them on top
const fromLibrary: SelectOption[] = orderBy(
  libraryBodies
  , [({brand}) => brand.toLowerCase(), ({type}) => types.indexOf(type), ({year = 0}) => year]
  , ['asc', 'asc', 'desc']
).map(({id, label, brand, type}) => {
  const Icon = icons[type]
  return {value: id, label, group: brand, icon: <Icon />}
})

/** The body of the device, its color and its camera, in the right panel. */
export function BodySection({device, body, color, onBodyChange, onColorChange, camera, onCameraChange}: {
  device: Device
  body: string | null
  color: string | null
  onBodyChange: (body: string | null) => void
  onColorChange: (color: string) => void
  camera: CameraChoice | null
  onCameraChange: (camera: CameraChoice | null) => void
}) {
  const {t} = useTranslation()
  const fitting = fittingBody(device)
  const shown = libraryBody(body ?? fitting)
  const bodies: SelectOption[] = [
    ...generic.map(({value, name, icon}) => ({value, label: t('Generic {{name}}', {name}), icon})), ...fromLibrary
  ]
  const fittingLabel = bodies.find(({value}) => value === fitting)?.label ?? ''

  return (
    <PanelSection title={t('Frame')}>
      <BodyFields
        body={body}
        onBodyChange={onBodyChange}
        bodies={bodies}
        color={shown ? colorOf(shown, color).name : 'black'}
        onColorChange={onColorChange}
        colors={shown ?
          shown.colors.map(({name, swatch}) => ({value: name, label: colorLabel(name), swatch})) :
          [{value: 'black', label: t('Black'), swatch: '#1a1a1c'}]}
        {...((body ?? fitting) === 'android' ? {
          camera: camera?.kind ?? null
          , onCameraChange: (kind) => onCameraChange(kind === null ? null : {
            kind: kind as CameraKind, position: camera?.position ?? 'center'
          })
          , cameras: [
            {value: 'punch', label: t('Pinhole')}
            , {value: 'island', label: t('Pill')}
            , {value: 'notch', label: t('Notch')}
          ]
          , ...(camera?.kind === 'punch' ? {
            position: camera.position
            , onPositionChange: (position) => onCameraChange({...camera, position: position as CameraPosition})
            , positions: [
              {value: 'left', label: t('Left')}
              , {value: 'center', label: t('Center')}
              , {value: 'right', label: t('Right')}
            ]
          } : {})
        } : {})}
        labels={{
          body: t('Device body'), auto: t('Auto ({{name}})', {name: fittingLabel}), reset: t('Reset to auto')
          , color: t('Body color'), empty: t('Nothing found')
          , camera: t('Camera'), noCamera: t('None'), position: t('Position')
        }}
      />
    </PanelSection>
  )
}
