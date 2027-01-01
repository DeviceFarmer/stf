import {useId, useState, type ReactNode} from 'react'
import {IconChevronDown} from '@tabler/icons-react'
import '@/components/ui/tokens.css'
import classes from './panel-section.module.css'

export interface PanelSectionProps {
  title: string
  children?: ReactNode

  /** Buttons at the end of the header. They stay when the section is closed. */
  actions?: ReactNode
  defaultOpen?: boolean
}

/** A titled part of a side panel that can be closed. */
export function PanelSection({title, children, actions, defaultOpen = true}: PanelSectionProps) {
  const [open, setOpen] = useState(defaultOpen)
  const id = useId()
  return (
    <section className={classes.root} aria-labelledby={`${id}-title`}>
      <div className={classes.header}>
        <h2 className={classes.title}>
          <button type='button' id={`${id}-title`} className={classes.trigger} aria-expanded={open}
            aria-controls={`${id}-content`} onClick={() => setOpen(!open)}>
            <IconChevronDown size={12} className={classes.chevron} />
            {title}
          </button>
        </h2>
        {actions}
      </div>
      <div id={`${id}-content`} hidden={!open} className={classes.content}>{children}</div>
    </section>
  )
}
