import {ColorSwatch, Tooltip} from '@mantine/core'
import {IconChevronDown, IconSparkles} from '@tabler/icons-react'
import {Button} from '@/components/ui/button'
import {Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger} from '@/components/ui/menu'
import {Select, type SelectOption} from '@/components/ui/select'
import classes from './body-fields.module.css'

export interface BodyColor {
  value: string
  label: string

  /** The color of the circle, in CSS. */
  swatch: string
}

export interface BodyFieldsProps {

  /** The chosen body, or null for the one that fits the device by itself. */
  body: string | null
  onBodyChange: (body: string | null) => void
  bodies: SelectOption[]
  color: string
  onColorChange?: (color: string) => void
  colors: BodyColor[]

  /** For a body that comes without a camera. Null for none. */
  camera?: string | null
  onCameraChange?: (camera: string | null) => void
  cameras?: SelectOption[]

  /** Where the camera is, if there is a choice. */
  position?: string
  onPositionChange?: (position: string) => void
  positions?: SelectOption[]
  labels: {
    body: string
    auto: string
    reset: string
    color: string
    empty: string
    camera: string
    noCamera: string
    position: string
  }
}

const auto = 'auto'
const noCamera = 'none'

/** What the body around a screen looks like. */
export function BodyFields({body, onBodyChange, bodies, color, onColorChange, colors, camera = null,
  onCameraChange, cameras = [], position, onPositionChange, positions = [], labels}: BodyFieldsProps) {
  const swatch = colors.find(({value}) => value === color)?.swatch ?? 'transparent'
  return (
    <div className={classes.root}>
      <Select
        label={labels.body}
        value={body ?? auto}
        onValueChange={(value) => onBodyChange(value === auto ? null : value)}
        options={[{value: auto, label: labels.auto, icon: <IconSparkles />}, ...bodies]}
        onReset={body === null ? undefined : () => onBodyChange(null)}
        resetLabel={labels.reset}
        searchable
        emptyLabel={labels.empty}
      />
      <Menu align='end'>
        <Tooltip label={labels.color}>
          <span>
            <MenuTrigger>
              <Button variant='secondary' aria-label={labels.color}>
                <ColorSwatch component='span' color={swatch} size={14} /><IconChevronDown />
              </Button>
            </MenuTrigger>
          </span>
        </Tooltip>
        <MenuContent>
          <MenuRadioGroup value={color} onValueChange={(value) => onColorChange?.(value)}>
            {colors.map(({value, label, swatch: shown}) => (
              <MenuRadioItem key={value} value={value}>
                <span className={classes.color}><ColorSwatch component='span' color={shown} size={14} />{label}</span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuContent>
      </Menu>
      {cameras.length > 0 && (
        <div className={classes.camera}>
          <Select
            label={labels.camera}
            value={camera ?? noCamera}
            onValueChange={(value) => onCameraChange?.(value === noCamera ? null : value)}
            options={[{value: noCamera, label: labels.noCamera}, ...cameras]}
          />
          {position !== undefined && positions.length > 0 && (
            <Select label={labels.position} value={position} onValueChange={(value) => onPositionChange?.(value)}
              options={positions} />
          )}
        </div>
      )}
    </div>
  )
}
