import {BoxFields} from '@/components/composite/workspace/box-fields'
import type {CanvasSection} from '@/components/composite/workspace/canvas'
import {boundsOf, type FrameBox, type FrameBoxes} from '@/components/composite/workspace/frame-box'
import {PanelSection} from '@/components/composite/workspace/panel-section'
import {minSectionSize, wrapBox} from '@/components/composite/workspace/section-box'
import {Button} from '@/components/ui/button'
import {useTranslation} from '@/core/i18n'
import {ArrangeSection} from './ArrangeSection'
import classes from './FramePanel.module.css'

const maxSize = 100_000

/** What the right panel shows for the selected section. */
export function SectionPanel({section: {id, box}, contents, onMove, onResize, onDelete}: {
  section: CanvasSection

  /** The frames and sections right in it. */
  contents: FrameBoxes

  /** Called when things move, with the contents of a section. */
  onMove: (boxes: FrameBoxes) => void
  onResize: (box: FrameBox) => void
  onDelete: () => void
}) {
  const {t} = useTranslation()
  const inside = Object.values(contents)

  function arrange(boxes: FrameBoxes) {
    onMove(boxes)

    // The section grows with its contents, or they would no longer be in it
    onResize(boundsOf([box, wrapBox(Object.values(boxes))]))
  }

  return (
    <>
      <PanelSection title={t('Layout')}>
        <BoxFields box={box} onBoxChange={(next) => onMove({[id]: next})} minWidth={minSectionSize} maxWidth={maxSize}
          labels={{x: t('X position'), y: t('Y position'), width: t('Width'), height: t('Height')}} />
        <div className={classes.controls}>
          <Button variant='secondary' disabled={!inside.length} onClick={() => onResize(wrapBox(inside))}>
            {t('Fit to contents')}
          </Button>
          <Button variant='destructive-outline' onClick={onDelete}>{t('Delete section')}</Button>
        </div>
      </PanelSection>
      {inside.length > 1 && <ArrangeSection title={t('Contents')} boxes={contents} onBoxesChange={arrange} />}
    </>
  )
}
