import {Avatar as MantineAvatar} from '@mantine/core'
import classes from './avatar.module.css'

export interface AvatarProps {

  /** Its initials show when there is no picture, on a colour of its own. */
  name: string
  src?: string | undefined
  size?: 'default' | 'lg'
}

/** Decorative: put the name next to it, or in the label of the button around it. */
export function Avatar({name, src, size = 'default'}: AvatarProps) {
  return (
    <MantineAvatar name={name} {...(src ? {src} : {})} alt='' aria-hidden color='initials' variant='filled'
      size={size === 'lg' ? 32 : 24} radius='xl' classNames={{placeholder: classes.initials!}} />
  )
}
