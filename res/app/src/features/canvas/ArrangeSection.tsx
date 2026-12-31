import {ArrangeFields} from '@/components/composite/workspace/arrange-fields'
import type {FrameBoxes} from '@/components/composite/workspace/frame-box'
import {PanelSection} from '@/components/composite/workspace/panel-section'
import {useTranslation} from '@/core/i18n'

/** The part of the right panel that lines up frames and sections. */
export function ArrangeSection({title, boxes, onBoxesChange}: {
  title: string
  boxes: FrameBoxes
  onBoxesChange: (boxes: FrameBoxes) => void
}) {
  const {t} = useTranslation()
  return (
    <PanelSection title={title}>
      <ArrangeFields
        key={Object.keys(boxes).sort().join()}
        boxes={boxes}
        onBoxesChange={onBoxesChange}
        labels={{
          left: t('Align left'), center: t('Align center'), right: t('Align right')
          , top: t('Align top'), middle: t('Align middle'), bottom: t('Align bottom')
          , distributeAcross: t('Distribute horizontally'), distributeDown: t('Distribute vertically')
          , layout: t('Auto layout'), free: t('Free'), row: t('Row'), column: t('Column'), grid: t('Grid')
          , align: t('Align'), justify: t('Justify'), start: t('Start'), end: t('End')
          , between: t('Space between'), gap: t('Gap'), columns: t('Columns')
          , width: t('Width'), height: t('Height')
        }}
      />
    </PanelSection>
  )
}
