import { MIN_ROW_HEIGHT } from '../core/cell-map'

export type RowResizeDrag = {
  pointerId: number
  rowIdx: number
  startY: number
  startH: number
  currentH: number
  minH: number
  documentId: string | number
}

export function beginRowResizeDrag(
  pointerId: number,
  rowIdx: number,
  startY: number,
  startH: number,
  documentId: string | number,
  minH = MIN_ROW_HEIGHT,
): RowResizeDrag {
  return {
    pointerId,
    rowIdx,
    startY,
    startH,
    currentH: startH,
    minH: Math.max(MIN_ROW_HEIGHT, minH),
    documentId,
  }
}

export function updateRowResizeDrag(drag: RowResizeDrag, clientY: number): RowResizeDrag {
  const currentH = Math.max(drag.minH, drag.startH + (clientY - drag.startY))
  if (currentH === drag.currentH) {
    return drag
  }
  return { ...drag, currentH }
}

export function finishRowResizeDrag(
  drag: RowResizeDrag,
  clientY: number,
  currentDocumentId: string | number,
  commit: (rowIdx: number, heightPx: number) => void,
): boolean {
  if (drag.documentId !== currentDocumentId) {
    return false
  }
  const finalH = Math.max(drag.minH, drag.startH + (clientY - drag.startY))
  if (finalH === drag.startH) {
    return false
  }
  commit(drag.rowIdx, finalH)
  return true
}
