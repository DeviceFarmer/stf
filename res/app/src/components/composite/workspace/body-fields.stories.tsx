import {useState} from 'react'
import {IconDeviceMobile, IconDeviceTablet} from '@tabler/icons-react'
import preview from '../../../../.storybook/preview'
import {BodyFields} from './body-fields'
import {PanelSection} from './panel-section'

const bodies = [
  {value: 'phone', label: 'Phone', icon: <IconDeviceMobile />}
  , {value: 'tablet', label: 'Tablet', icon: <IconDeviceTablet />}
]
const colors = [
  {value: 'black', label: 'Black', swatch: '#1a1a1c'}
  , {value: 'silver', label: 'Silver', swatch: '#d8d8dc'}
]

const cameras = [{value: 'punch', label: 'Pinhole'}, {value: 'notch', label: 'Notch'}]
const positions = [{value: 'left', label: 'Left'}, {value: 'center', label: 'Center'}]

function Example() {
  const [body, setBody] = useState<string | null>(null)
  const [color, setColor] = useState('black')
  const [camera, setCamera] = useState<string | null>(null)
  const [position, setPosition] = useState('left')
  return (
    <div style={{width: 320, background: 'var(--figma-color-bg)', color: 'var(--figma-color-text)', fontSize: 11}}>
      <PanelSection title='Frame'>
        <BodyFields body={body} onBodyChange={setBody} bodies={bodies} color={color} onColorChange={setColor}
          colors={colors} camera={camera} onCameraChange={setCamera} cameras={cameras}
          {...(camera === 'punch' ? {position, onPositionChange: setPosition, positions} : {})} labels={{body: 'Device body', auto: 'Auto', reset: 'Reset to auto', color: 'Body color', empty: 'Nothing found'
            , camera: 'Camera', noCamera: 'None', position: 'Position'}} />
      </PanelSection>
    </div>
  )
}

const meta = preview.meta({title: 'Composites/BodyFields', component: Example, parameters: {controls: {disable: true}}})

export const Playground = meta.story()
