import { makeCellKey } from '../core/cell-map'
import { clearBoundsInMap, type GridSelection, type SelectionBounds } from './spec-editor-clipboard'

export type GridCell = { row: number; col: number }
export type GridRange = Extract<GridSelection, { kind: 'range' }>

type RangeMoveContext = {
  getCellData: () => Map<string, string>
  applyCellDataUpdate: (updater: (current: Map<string, string>) => Map<string, string>) => void
  confirmOverwrite: () => boolean
}

export function rangeFromDrag(start: GridCell, end: GridCell): GridRange | null {
  if (start.row === end.row && start.col === end.col) return null
  return { kind: 'range', row0: start.row, col0: start.col, row1: end.row, col1: end.col }
}

export function boundsContain(bounds: SelectionBounds, row: number, col: number): boolean {
  return row >= bounds.row0 && row <= bounds.row1 && col >= bounds.col0 && col <= bounds.col1
}

export function getRangeMovePreview(
  source: SelectionBounds,
  grab: GridCell,
  hover: GridCell | null,
  rows: number,
  cols: number,
): SelectionBounds | null {
  if (hover === null) return null
  const dr = hover.row - grab.row
  const dc = hover.col - grab.col
  if (dr === 0 && dc === 0) return null

  const target = {
    row0: source.row0 + dr,
    col0: source.col0 + dc,
    row1: source.row1 + dr,
    col1: source.col1 + dc,
  }
  if (target.row0 < 0 || target.col0 < 0 || target.row1 >= rows || target.col1 >= cols) return null
  return target
}

export function commitRangeMove(
  source: SelectionBounds,
  target: SelectionBounds | null,
  context: RangeMoveContext,
): boolean {
  if (target === null) return false
  const before = context.getCellData()
  let wouldOverwrite = false
  for (let row = target.row0; row <= target.row1; row += 1) {
    for (let col = target.col0; col <= target.col1; col += 1) {
      if (!boundsContain(source, row, col) && (before.get(makeCellKey(row, col)) ?? '') !== '') {
        wouldOverwrite = true
      }
    }
  }
  if (wouldOverwrite && !context.confirmOverwrite()) return false

  const next = new Map(before)
  clearBoundsInMap(next, source)
  for (let row = source.row0; row <= source.row1; row += 1) {
    for (let col = source.col0; col <= source.col1; col += 1) {
      // Read the original map even when this destination overlaps a source cell.
      const value = before.get(makeCellKey(row, col)) ?? ''
      const destKey = makeCellKey(target.row0 + row - source.row0, target.col0 + col - source.col0)
      if (value === '') {
        next.delete(destKey)
      } else {
        next.set(destKey, value)
      }
    }
  }

  context.applyCellDataUpdate((current) => current === before ? next : current)
  return true
}
