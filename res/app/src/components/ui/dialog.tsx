import {useRef, type ReactNode} from 'react'
import {Modal} from '@mantine/core'
import {IconX} from '@tabler/icons-react'
import './tokens.css'
import classes from './dialog.module.css'

export interface DialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode

  /** `page` is as large as the window allows and lets its content reach the edges. */
  size?: 'default' | 'page'
  closeLabel?: string
  children?: ReactNode
}

export function Dialog({open, onOpenChange, title, size = 'default', closeLabel = 'Close', children}: DialogProps) {
  const root = useRef<HTMLDivElement>(null)

  // Mantine tells every open dialog about Escape. It is for the one with the focus.
  function close() {
    const focused = document.activeElement?.closest('[aria-modal="true"]')
    if (!focused || root.current?.contains(focused)) {
      onOpenChange(false)
    }
  }

  return (
    <Modal
      ref={root}
      opened={open}
      onClose={close}
      title={title}
      size={size === 'page' ? 'min(1440px, calc(100vw - 48px))' : 440}
      centered
      padding={0}
      overlayProps={{backgroundOpacity: 0.3}}
      closeButtonProps={{'aria-label': closeLabel, icon: <IconX size={16} />}}
      attributes={{content: {'data-size': size}}}
      classNames={{
        content: classes.content!
        , header: classes.header!
        , title: classes.title!
        , close: classes.close!
        , body: classes.body!
      }}
    >
      {children}
    </Modal>
  )
}
