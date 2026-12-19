import type { ColumnWidths } from 'react-data-grid'
import { DEFAULT_WIDTH, GRID_ROW_HEADER_COL_KEY, makeCellKey } from '../core/cell-map'

export const ROW_NUMBER_KEY = '__rowNumber' as const
export const GRID_COL_KEY_PREFIX = 'col:'

export type GridColumnSpec = {
  index: number
  key: string
  label: string
}

export type GridRow = Record<string, string> & { __rowNumber: string }

export function toExcelColumnName(index: number): string {
  let current = index
  let result = ''

  while (current >= 0) {
    result = String.fromCharCode((current % 26) + 65) + result
    current = Math.floor(current / 26) - 1
  }

  return result
}

export function gridColumnKey(index: number): string {
  return `${GRID_COL_KEY_PREFIX}${index}`
}

export function parseGridColumnIndex(key: string, maxCols: number): number | null {
  if (!key.startsWith(GRID_COL_KEY_PREFIX)) {
    return null
  }
  const raw = key.slice(GRID_COL_KEY_PREFIX.length)
  if (!/^(0|[1-9]\d*)$/.test(raw)) {
    return null
  }
  const index = Number(raw)
  return index < maxCols ? index : null
}

export function buildGridColumnSpecs(displayColCount: number): GridColumnSpec[] {
  const count = Math.max(0, Math.floor(displayColCount))
  return Array.from({ length: count }, (_, index) => ({
    index,
    key: gridColumnKey(index),
    label: toExcelColumnName(index),
  }))
}

export function buildGridRows(
  data: ReadonlyMap<string, string>,
  displayRowCount: number,
  visibleColCount: number,
): GridRow[] {
  const rows: GridRow[] = []
  for (let r = 0; r < displayRowCount; r += 1) {
    const row: GridRow = { __rowNumber: String(r + 1) }
    for (let c = 0; c < visibleColCount; c += 1) {
      row[gridColumnKey(c)] = data.get(makeCellKey(r, c)) ?? ''
    }
    rows.push(row)
  }
  return rows
}

export function buildRdgColumnWidths(
  colWidths: ReadonlyMap<number, number>,
  columnCount: number,
): Map<string, { type: 'resized'; width: number }> {
  const m = new Map<string, { type: 'resized'; width: number }>()
  m.set(ROW_NUMBER_KEY, {
    type: 'resized',
    width: colWidths.get(GRID_ROW_HEADER_COL_KEY) ?? DEFAULT_WIDTH,
  })
  for (let i = 0; i < columnCount; i += 1) {
    m.set(gridColumnKey(i), { type: 'resized', width: colWidths.get(i) ?? DEFAULT_WIDTH })
  }
  return m
}

export function columnWidthsToColWidths(
  cw: ColumnWidths,
  columnCount: number,
): Map<number, number> {
  const next = new Map<number, number>()
  const rowEntry = cw.get(ROW_NUMBER_KEY)
  if (rowEntry !== undefined && typeof rowEntry.width === 'number') {
    next.set(GRID_ROW_HEADER_COL_KEY, rowEntry.width)
  }
  for (let i = 0; i < columnCount; i += 1) {
    const entry = cw.get(gridColumnKey(i))
    if (entry !== undefined && typeof entry.width === 'number') {
      next.set(i, entry.width)
    }
  }
  return next
}
