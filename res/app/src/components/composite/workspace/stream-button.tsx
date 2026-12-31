import {Tooltip} from '@mantine/core'
import {IconPlayerPause, IconPlayerPlay} from '@tabler/icons-react'
import {Button, type ButtonProps} from '@/components/ui/button'

export interface StreamButtonProps extends Omit<ButtonProps, 'children' | 'variant' | 'asChild'> {
  streaming: boolean
  onStreamingChange: (streaming: boolean) => void

  /** What is going on, and what a click does. */
  labels: {streaming: string, paused: string, pause: string, play: string}
}

/** Shows whether the screens are live, and pauses or plays all of them. */
export function StreamButton({streaming, onStreamingChange, labels, ...props}: StreamButtonProps) {
  const Icon = streaming ? IconPlayerPause : IconPlayerPlay
  return (
    <Tooltip label={streaming ? labels.pause : labels.play}>
      <Button {...props} variant={streaming ? 'destructive' : 'default'} onClick={() => onStreamingChange(!streaming)}>
        <Icon />
        {streaming ? labels.streaming : labels.paused}
      </Button>
    </Tooltip>
  )
}
