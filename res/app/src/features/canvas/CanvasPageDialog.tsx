import type {ReactNode} from 'react'
import {useNavigate} from 'react-router'
import {Dialog} from '@/components/ui/dialog'
import {useTranslation} from '@/core/i18n'

/** A page of the classic UI, over the canvas. Closing it leads back to the canvas. */
export function CanvasPageDialog({title, children}: {title: string, children: ReactNode}) {
  const {t} = useTranslation()
  const navigate = useNavigate()
  return (
    <Dialog open onOpenChange={() => navigate('/canvas')} title={t(title)} size='page' closeLabel={t('Close')}>
      {children}
    </Dialog>
  )
}
