import preview from '../../../../.storybook/preview'
import {cameraKinds, cameraPositions} from '@/core/device-bodies/camera'
import {DeviceCamera, type DeviceCameraProps} from './device-camera'

function Example({rotation = 0, ...props}: DeviceCameraProps) {
  const [width, height] = rotation % 180 ? [560, 260] : [260, 560]
  return (
    <div style={{
      position: 'relative', containerType: 'size', width, height, margin: 8, borderRadius: 14
      , background: 'linear-gradient(135deg, #0d99ff, #9747ff)', boxShadow: '0 0 0 7px #050608'
    }}>
      <DeviceCamera {...props} rotation={rotation} />
    </div>
  )
}

const meta = preview.meta({
  title: 'Composites/DeviceCamera'
  , component: Example
  , args: {kind: 'punch', position: 'center', pixelsPerInch: 96, rotation: 0}
  , argTypes: {
    kind: {control: 'inline-radio', options: cameraKinds}
    , position: {control: 'inline-radio', options: cameraPositions}
    , pixelsPerInch: {control: {type: 'range', min: 24, max: 384}}
    , rotation: {control: 'inline-radio', options: [0, 90, 180, 270]}
  }
})

export const Playground = meta.story()

export const Kinds = meta.story({
  render: ({pixelsPerInch, rotation}) => (
    <div style={{display: 'flex', flexWrap: 'wrap', gap: 24}}>
      {cameraKinds.map((kind) => (
        <Example key={kind} kind={kind} pixelsPerInch={pixelsPerInch} rotation={rotation ?? 0} />
      ))}
    </div>
  )
})

export const Positions = meta.story({
  render: ({pixelsPerInch, rotation}) => (
    <div style={{display: 'flex', flexWrap: 'wrap', gap: 24}}>
      {cameraPositions.map((position) => (
        <Example key={position} kind='punch' position={position} pixelsPerInch={pixelsPerInch}
          rotation={rotation ?? 0} />
      ))}
    </div>
  )
})
