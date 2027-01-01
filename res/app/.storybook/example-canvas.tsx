import {useState, type ComponentProps} from 'react'
import {CanvasProvider, WorkspaceCanvas, type CanvasFrame, type CanvasSection} from '../src/components/composite/workspace/canvas'
import type {FrameBoxes} from '../src/components/composite/workspace/frame-box'

/** Stands for a screen. Its button can only be used once the frame is entered. */
export function ExampleContent() {
  const [clicks, setClicks] = useState(0)
  return (
    <div style={{display: 'grid', placeItems: 'center', height: '100%', borderRadius: 16, background: '#111', color: '#fff'}}>
      <button type='button' onClick={() => setClicks(clicks + 1)}>Clicked {clicks}</button>
    </div>
  )
}

export const exampleFrames: CanvasFrame[] = [
  {id: 'pixel', label: 'Pixel 9', box: {x: 60, y: 60, width: 180, height: 390}, content: <ExampleContent />}
  , {id: 'tab', label: 'Galaxy Tab', box: {x: 320, y: 60, width: 400, height: 300}, content: <ExampleContent />}
  , {id: 'iphone', label: 'iPhone 17', box: {x: 800, y: 120, width: 180, height: 390}, content: <ExampleContent />}
]

export interface ExampleCanvasProps extends Partial<Omit<ComponentProps<typeof WorkspaceCanvas>, 'selected'>> {
  initialSelected?: string[]
}

/** A canvas that keeps its own state. */
export function ExampleCanvas({frames: initial = [], sections: initialSections = [], initialSelected = [],
  onDraw, onEnteredChange, ...props}: ExampleCanvasProps) {
  const [sections, setSections] = useState<CanvasSection[]>(initialSections)
  const [boxes, setBoxes] = useState<FrameBoxes>({})
  const [selected, setSelected] = useState(initialSelected)
  const [entered, setEntered] = useState<string | null>(null)
  return (
    <WorkspaceCanvas
      {...props}
      frames={initial.map((frame) => ({...frame, box: boxes[frame.id] ?? frame.box}))}
      sections={sections.map((section) => ({...section, box: boxes[section.id] ?? section.box}))}
      onSectionRename={(id, label) => (
        setSections(sections.map((section) => (section.id === id ? {...section, label} : section))))}
      onDelete={(ids) => setSections(sections.filter(({id}) => !ids.includes(id)))}
      onDraw={(box) => {
        const id = `section-${sections.length + 1}`
        setSections([...sections, {id, label: `Section ${sections.length + 1}`, box}])
        setSelected([id])
        onDraw?.(box)
      }}
      onBoxesChange={(changed) => setBoxes((current) => ({...current, ...changed}))}
      selected={selected}
      onSelectedChange={(ids) => {
        setSelected(ids)
        setEntered(null)
      }}
      entered={entered}
      onEnteredChange={(id) => {
        setEntered(id)
        onEnteredChange?.(id)
      }}
    />
  )
}

export {CanvasProvider}
