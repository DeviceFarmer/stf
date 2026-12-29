import {useEffect, useRef, useState, type RefObject} from 'react'
import {hoverNode, selectNode, setPicking, useInspector} from './inspector-store'
import {nodeAt, type UiNode, type UiTree} from './ui-source'
import './InspectorOverlay.css'

interface Box {
  left: number
  top: number
  width: number
  height: number
}

function sameBox(a: Box | null, b: Box | null) {
  return a === b || Boolean(a && b && a.left === b.left && a.top === b.top &&
    a.width === b.width && a.height === b.height)
}

/** The picture's box inside the screen element; the canvas box already accounts for rotation. */
function measure(root: HTMLElement, canvas: HTMLCanvasElement): Box | null {
  const outer = root.getBoundingClientRect()
  const inner = canvas.getBoundingClientRect()
  if (!inner.width || !inner.height) {
    return null
  }
  return {left: inner.left - outer.left, top: inner.top - outer.top, width: inner.width, height: inner.height}
}

function highlightStyle(tree: UiTree, node: UiNode | null | undefined, box: Box) {
  const rect = node?.rect
  if (!rect || !tree.width || !tree.height) {
    return null
  }
  return {
    left: box.left + rect.x / tree.width * box.width
    , top: box.top + rect.y / tree.height * box.height
    , width: rect.width / tree.width * box.width
    , height: rect.height / tree.height * box.height
  }
}

/**
 * Highlights inspected elements on the device screen and, while picking, takes clicks away
 * from the touch handlers that listen on the screen element.
 */
export function InspectorOverlay({serial, rootRef, canvasRef}: {
  serial: string
  rootRef: RefObject<HTMLDivElement | null>
  canvasRef: RefObject<HTMLCanvasElement | null>
}) {
  const {tree, selected, hovered, picking} = useInspector(serial)
  const overlayRef = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<Box | null>(null)
  const active = Boolean(tree && (picking || selected !== null || hovered !== null))

  // Follows resizes and the animated turn on rotation.
  useEffect(() => {
    const root = rootRef.current
    const canvas = canvasRef.current
    if (!active || !root || !canvas) {
      return undefined
    }
    let frame = 0
    const tick = () => {
      const next = measure(root, canvas)
      setBox(current => sameBox(current, next) ? current : next)
      frame = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(frame)
  }, [active, rootRef, canvasRef])

  useEffect(() => {
    const overlay = overlayRef.current
    const canvas = canvasRef.current
    if (!picking || !tree || !overlay || !canvas) {
      return undefined
    }
    function nodeUnder(clientX: number, clientY: number) {
      const rect = canvas!.getBoundingClientRect()
      const u = (clientX - rect.left) / rect.width
      const v = (clientY - rect.top) / rect.height
      return u < 0 || u > 1 || v < 0 || v > 1 ? null : nodeAt(tree!, u, v)
    }
    function block(event: Event) {
      event.stopPropagation()
      event.preventDefault()
    }
    function pick(clientX: number, clientY: number) {
      const node = nodeUnder(clientX, clientY)
      if (node) {
        selectNode(serial, node.id)
      }
      setPicking(serial, false)
    }
    function onMouseMove(event: MouseEvent) {
      block(event)
      hoverNode(serial, nodeUnder(event.clientX, event.clientY)?.id ?? null)
    }
    function onMouseDown(event: MouseEvent) {
      block(event)
      if (event.button === 0) {
        pick(event.clientX, event.clientY)
      }
    }
    function onTouchStart(event: TouchEvent) {
      block(event)
      const touch = event.changedTouches[0]
      if (touch) {
        pick(touch.clientX, touch.clientY)
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setPicking(serial, false)
      }
    }
    const blocked = ['mouseup', 'click', 'wheel', 'touchmove', 'touchend', 'contextmenu'] as const
    overlay.addEventListener('mousemove', onMouseMove)
    overlay.addEventListener('mousedown', onMouseDown)
    overlay.addEventListener('touchstart', onTouchStart, {passive: false})
    blocked.forEach(type => overlay.addEventListener(type, block, {passive: false}))
    window.addEventListener('keydown', onKeyDown)
    return () => {
      overlay.removeEventListener('mousemove', onMouseMove)
      overlay.removeEventListener('mousedown', onMouseDown)
      overlay.removeEventListener('touchstart', onTouchStart)
      blocked.forEach(type => overlay.removeEventListener(type, block))
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [picking, tree, serial, canvasRef])

  if (!tree || !active) {
    return null
  }
  // A capture from the other orientation would point at the wrong places.
  const stale = !box || (tree.width > tree.height) !== (box.width > box.height)
  const hoveredStyle = !stale && hovered !== selected ? highlightStyle(tree, tree.nodes[hovered ?? -1], box) : null
  const selectedStyle = !stale ? highlightStyle(tree, tree.nodes[selected ?? -1], box) : null
  return (
    <div
      ref={overlayRef}
      className={`stf-inspector-overlay${picking ? ' picking' : ''}`}
      onMouseLeave={() => picking && hoverNode(serial, null)}
    >
      {selectedStyle && <div className='stf-inspector-highlight selected' style={selectedStyle} />}
      {hoveredStyle && <div className='stf-inspector-highlight hovered' style={hoveredStyle} />}
    </div>
  )
}
