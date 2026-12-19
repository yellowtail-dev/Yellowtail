import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import {
  selectionToBounds,
  type ClipboardActionContext,
  type GridSelection,
  type SelectionBounds,
} from './spec-editor-clipboard'
import {
  commitRangeMove,
  getRangeMovePreview,
  rangeFromDrag,
  type GridCell,
  type GridRange,
} from './spec-editor-range'

type Drag = {
  id: number
  element: HTMLDivElement
  documentId: string | number
  start: GridCell
  lastHover: GridCell | null
  source: SelectionBounds | null
}

type RangeDragOptions = Pick<ClipboardActionContext, 'getDocumentId' | 'getCellData' | 'applyCellDataUpdate'> & {
  selection: GridSelection | null
  rows: number
  cols: number
  onSelectRange: (range: GridRange) => void
  onMoveRange: (destination: SelectionBounds) => void
}

function findDataCell(target: Element | null, viewport: HTMLElement): GridCell | null {
  const content = target?.closest('[role="gridcell"]')?.querySelector<HTMLElement>('[data-spec-grid-row]')
  if (!content || !viewport.contains(content)) return null
  return { row: Number(content.dataset.specGridRow), col: Number(content.dataset.specGridCol) }
}

export function useSpecEditorRange({
  selection,
  rows,
  cols,
  getDocumentId,
  getCellData,
  applyCellDataUpdate,
  onSelectRange,
  onMoveRange,
}: RangeDragOptions) {
  const dragRef = useRef<Drag | null>(null)
  const [dragSelection, setDragSelection] = useState<GridRange | null>(null)
  const [movePreview, setMovePreview] = useState<SelectionBounds | null>(null)
  const activeSelection = dragSelection ?? selection
  const selectedRange = activeSelection?.kind === 'range' ? activeSelection : null
  const rangeBounds = selectedRange === null ? null : selectionToBounds(selectedRange, rows, cols)

  const cancelDrag = useCallback(() => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    if (drag.element.hasPointerCapture(drag.id)) {
      drag.element.releasePointerCapture(drag.id)
    }
    setDragSelection(null)
    setMovePreview(null)
  }, [])

  useEffect(() => {
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dragRef.current) {
        event.preventDefault()
        event.stopPropagation()
        cancelDrag()
      }
    }
    window.addEventListener('keydown', cancelOnEscape, true)
    window.addEventListener('blur', cancelDrag)
    return () => {
      window.removeEventListener('keydown', cancelOnEscape, true)
      window.removeEventListener('blur', cancelDrag)
    }
  }, [cancelDrag])

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary || dragRef.current) return
    const target = event.target as Element
    const start = findDataCell(target, event.currentTarget)
    if (!start) return
    const source = target.closest('[data-spec-range-edge]') ? rangeBounds : null
    dragRef.current = {
      id: event.pointerId,
      element: event.currentTarget,
      documentId: getDocumentId(),
      start,
      lastHover: start,
      source,
    }
    if (source) {
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
    }
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.id !== event.pointerId) return
    if (!(event.buttons & 1) || drag.documentId !== getDocumentId()) {
      cancelDrag()
      return
    }
    // Pointer capture routes events to the viewport; hit-test the cell under the cursor.
    const hover = findDataCell(document.elementFromPoint(event.clientX, event.clientY), drag.element)
    if (hover?.row === drag.lastHover?.row && hover?.col === drag.lastHover?.col) return
    drag.lastHover = hover
    if (drag.source) {
      setMovePreview(getRangeMovePreview(drag.source, drag.start, hover, rows, cols))
    } else if (hover) {
      const range = rangeFromDrag(drag.start, hover)
      if (range && !drag.element.hasPointerCapture(drag.id)) {
        drag.element.setPointerCapture(drag.id)
      }
      setDragSelection(range)
    }
  }

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.id !== event.pointerId || event.button !== 0) return
    const captured = drag.element.hasPointerCapture(drag.id)
    cancelDrag()
    if (!captured || drag.documentId !== getDocumentId()) return
    const hover = findDataCell(document.elementFromPoint(event.clientX, event.clientY), drag.element)
    if (!hover) return
    if (drag.source) {
      const target = getRangeMovePreview(drag.source, drag.start, hover, rows, cols)
      if (target && commitRangeMove(drag.source, target, {
        getCellData,
        applyCellDataUpdate: (update) => applyCellDataUpdate((current) =>
          getDocumentId() === drag.documentId ? update(current) : current,
        ),
        confirmOverwrite: () => window.confirm('移動先の入力済みセルを上書きしますか？'),
      })) {
        onMoveRange(target)
      }
    } else {
      const range = rangeFromDrag(drag.start, hover)
      if (range) onSelectRange(range)
    }
  }

  const onPointerLeave = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (drag?.id === event.pointerId && !drag.element.hasPointerCapture(drag.id)) cancelDrag()
  }

  const onPointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.id === event.pointerId) cancelDrag()
  }

  return {
    activeSelection,
    dragSelection,
    rangeBounds,
    movePreview,
    dragHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerLeave,
      onPointerCancel,
      onLostPointerCapture: onPointerCancel,
    },
  }
}
