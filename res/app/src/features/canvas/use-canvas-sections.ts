import {useState} from 'react'
import sortBy from 'lodash/sortBy'
import type {CanvasSection} from '@/components/composite/workspace/canvas'
import type {FrameBox, FrameBoxes} from '@/components/composite/workspace/frame-box'

/** The sections of the canvas. */
// TODO: Sync with the backend, along with the frames.
export function useCanvasSections() {
  const [sections, setSections] = useState<CanvasSection[]>([])
  const [count, setCount] = useState(0)

  return {
    sections

    /** Adds a section, and returns its id. */
    , add: (box: FrameBox, nameOf: (number: number) => string): string => {
      const number = count + 1
      const id = `section-${number}`
      setCount(number)
      setSections([{id, label: nameOf(number), box}, ...sections])
      return id
    }
    , rename: (id: string, label: string) => (
      setSections(sections.map((section) => (section.id === id ? {...section, label} : section))))
    , remove: (ids: string[]) => setSections(sections.filter(({id}) => !ids.includes(id)))
    , reorder: (ids: string[]) => setSections(sortBy(sections, ({id}) => ids.indexOf(id)))
    , setBoxes: (boxes: FrameBoxes) => (
      setSections((current) => current.map((section) => ({...section, box: boxes[section.id] ?? section.box}))))
  }
}
