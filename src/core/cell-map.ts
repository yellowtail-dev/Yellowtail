import { getYellowtailRowValue, type YellowtailRow } from './yellowtail-engine'

/** Initial rows/cols before user scrolls to expand (spreadsheet-style growth). */
export const INITIAL_GRID_ROWS = 100
export const INITIAL_GRID_COLS = 20

/** How many rows/cols to append when scrolling near the bottom/right edge. */
export const GRID_EXPAND_ROW_CHUNK = 50
export const GRID_EXPAND_COL_CHUNK = 10

/** Distance from scroll edge (px) that triggers expansion. */
export const GRID_EXPAND_EDGE_PX = 72

/** @deprecated Use INITIAL_GRID_ROWS */
export const SPEC_GRID_DISPLAY_ROWS = INITIAL_GRID_ROWS
/** @deprecated Use INITIAL_GRID_COLS */
export const SPEC_GRID_DISPLAY_COLS = INITIAL_GRID_COLS

/** Default pixel size when `colWidths` / `rowHeights` has no entry for that index. */
export const DEFAULT_WIDTH = 100
export const DEFAULT_HEIGHT = 25

/** Minimum row height when dragging row boundaries (px). */
export const MIN_ROW_HEIGHT = 18

/**
 * Key for the row-header column (`#`) inside `colWidths`. Data columns use `0..(columnCount-1)`.
 */
export const GRID_ROW_HEADER_COL_KEY = -1

/** Parse sparse keys to infer max row/col indices (for sizing grid after load). */
export function inferExtentsFromCellMap(data: Map<string, string>): {
  maxRow: number
  maxCol: number
} {
  let maxRow = -1
  let maxCol = -1
  for (const key of data.keys()) {
    const sep = key.indexOf('-')
    if (sep <= 0) continue
    const r = Number(key.slice(0, sep))
    const c = Number(key.slice(sep + 1))
    if (!Number.isInteger(r) || !Number.isInteger(c)) continue
    maxRow = Math.max(maxRow, r)
    maxCol = Math.max(maxCol, c)
  }
  return { maxRow, maxCol }
}

export function makeCellKey(row: number, col: number): string {
  return `${row}-${col}`
}

/** セルの区切りと引用符内の改行・タブを区別する。外部の末尾改行は行に含めない。 */
export function parseClipboardTsvToMatrix(text: string): string[][] {
  // 区切りのないテキストは、引用符も含めてそのまま1セルの値にする。
  if (!/[\t\r\n]/.test(text)) return [[text]]
  const rows: string[][] = []
  let row: string[] = []
  // 閉じ引用符の直後が境界でない場合は、従来どおり通常の文字として読む。
  const field = /"((?:[^"]|"")*)"(?=[\t\r\n]|$)|[^\t\r\n]*/y
  while (true) {
    const match = field.exec(text)!
    row.push(match[1] === undefined ? match[0] : match[1].replace(/""/g, '"'))
    const separator = text[field.lastIndex]
    if (separator !== '\t') {
      rows.push(row)
      row = []
    }
    if (separator === undefined) break
    field.lastIndex += separator === '\r' && text[field.lastIndex + 1] === '\n' ? 2 : 1
    if (separator !== '\t' && field.lastIndex === text.length) break
  }
  return rows
}

export function matrixToTsv(rows: string[][]): string {
  if (rows.length === 1 && rows[0].length === 1) {
    const value = rows[0][0]
    // 空セルは終端付きTSVにし、引用符2文字の文字列と区別する。
    if (value === '') return '""\n'
    if (!/[\t\r\n]/.test(value)) return value
  }
  // 最終行が空の1セルでも、外部テキストの末尾改行と区別する。
  return rows.map((row, i) => row.map(value =>
    /[\t\r\n"]/.test(value) || (i === rows.length - 1 && row.length === 1 && value === '')
      ? '"' + value.replace(/"/g, '""') + '"' : value,
  ).join('\t')).join('\n')
}

export function padColumnHeaders(existing: string[], displayCols: number): string[] {
  const out = existing.slice(0, displayCols)
  const used = new Set(out)
  let suffix = out.length
  while (out.length < displayCols) {
    let candidate = `col_${suffix}`
    while (used.has(candidate)) {
      suffix += 1
      candidate = `col_${suffix}`
    }
    out.push(candidate)
    used.add(candidate)
    suffix += 1
  }
  return out
}

export function yellowtailRowsToCellMap(
  rows: YellowtailRow[],
  headers: string[],
): Map<string, string> {
  const map = new Map<string, string>()
  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r]
    for (let c = 0; c < headers.length; c += 1) {
      const value = getYellowtailRowValue(row, headers[c])
      if (value !== '') {
        map.set(makeCellKey(r, c), value)
      }
    }
  }
  return map
}

export function cellMapToYellowtailRows(
  data: Map<string, string>,
  headers: string[],
): YellowtailRow[] {
  if (data.size === 0) {
    return []
  }

  let maxRow = -1
  for (const key of data.keys()) {
    const idx = key.indexOf('-')
    if (idx <= 0) {
      continue
    }
    const r = Number(key.slice(0, idx))
    const c = Number(key.slice(idx + 1))
    if (!Number.isInteger(r) || !Number.isInteger(c) || c < 0 || c >= headers.length) {
      continue
    }
    maxRow = Math.max(maxRow, r)
  }

  if (maxRow < 0) {
    return []
  }

  const rows: YellowtailRow[] = []
  for (let r = 0; r <= maxRow; r += 1) {
    const row = Object.create(null) as YellowtailRow
    let hasContent = false
    for (let c = 0; c < headers.length; c += 1) {
      const value = data.get(makeCellKey(r, c)) ?? ''
      row[headers[c]] = value
      if (String(value).trim() !== '') {
        hasContent = true
      }
    }
    if (hasContent) {
      rows.push(row)
    }
  }
  return rows
}
