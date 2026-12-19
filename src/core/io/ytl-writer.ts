import type { Sheet } from '../models/sheet'

type Cell = {
  row: number
  column: number
  value: string
}

type CellBlock = {
  minRow: number
  minCol: number
  maxCol: number
  cells: Cell[]
}

type EmittedBlock = {
  startRow: number
  startCol: number
  rowSpan: number
  lines: string[]
}

const SEPARATOR_CELL = /^[ \t]*:?-{3,}:?[ \t]*$/
const FENCE_START = /^`{3,}/

function isValidCoordinate(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && Number.isSafeInteger(value + 1)
}

function formatColumn(column: number): string {
  let n = column + 1
  let result = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    result = String.fromCharCode(65 + rem) + result
    n = Math.floor((n - 1) / 26)
  }
  return result
}

function formatCoord(row: number, column: number): string {
  return `@${formatColumn(column)}${row + 1}`
}

function escapeTableCell(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|')
}

function chooseFence(contentLines: readonly string[]): string {
  let maxRun = 2
  for (const line of contentLines) {
    const match = /^`+/.exec(line)
    if (match && match[0].length > maxRun) {
      maxRun = match[0].length
    }
  }
  return '`'.repeat(maxRun + 1)
}

function formatFencedBlock(value: string): string[] {
  const withoutCrlf = value.replace(/\r\n/g, '')
  const hasCrlf = value.includes('\r\n')
  const hasBareCr = withoutCrlf.includes('\r')
  const hasBareLf = withoutCrlf.includes('\n')

  let kind = ''
  let contentLines: string[]

  if (hasBareCr || (hasCrlf && hasBareLf)) {
    kind = 'json-string'
    contentLines = [JSON.stringify(value)]
  } else if (hasCrlf) {
    kind = 'crlf'
    contentLines = value.split('\r\n')
  } else {
    contentLines = value.split('\n')
  }

  const fence = chooseFence(contentLines)
  return [`${fence}${kind}`, ...contentLines, fence]
}

function needsFenceAsStandalone(value: string): boolean {
  if (value.includes('\n') || value.includes('\r')) {
    return true
  }
  if (value.startsWith('@') || FENCE_START.test(value)) {
    return true
  }
  return value.length >= 2 && value.startsWith('|') && value.endsWith('|')
}

function extractValidatedCells(sheet: Sheet): Cell[] {
  if (sheet.attributeImports && sheet.attributeImports.length > 0) {
    throw new Error('YTL v0 では attributeImports を出力できません')
  }
  if (sheet.tables && sheet.tables.length > 0) {
    throw new Error('YTL v0 では tables を出力できません')
  }

  const occupied = new Set<string>()
  const cells: Cell[] = []

  for (const element of sheet.elements) {
    if (element.id !== undefined) {
      throw new Error('YTL v0 では要素の id を出力できません')
    }
    if (Object.keys(element.attributes).length > 0) {
      throw new Error('YTL v0 では要素の attributes を出力できません')
    }

    const { row, column } = element.placement
    if (!isValidCoordinate(row) || !isValidCoordinate(column)) {
      throw new Error('不正な座標のため出力できません')
    }

    if (element.value === '') {
      continue
    }

    const key = `${row},${column}`
    if (occupied.has(key)) {
      throw new Error('同じ座標に複数の要素が配置されています')
    }
    occupied.add(key)
    cells.push({ row, column, value: element.value })
  }

  cells.sort((a, b) => a.row - b.row || a.column - b.column)
  return cells
}

const MIN_SPARSE_AREA = 1_024
const EMPTY_COLUMN_BREAK = 3

// 大きく疎な表では、空セルを縦棒で埋めずに行ごとに近い値だけをまとめる。
function appendBlock(blocks: CellBlock[], cells: Cell[], minCol: number, maxCol: number) {
  const minRow = cells[0].row
  const area = (cells[cells.length - 1].row - minRow + 1) * (maxCol - minCol + 1)
  if (area < MIN_SPARSE_AREA || cells.length * 8 >= area) {
    blocks.push({ minRow, minCol, maxCol, cells })
    return
  }

  let start = 0
  for (let i = 1; i <= cells.length; i++) {
    const prev = cells[i - 1]
    const next = cells[i]
    if (next && next.row === prev.row && next.column - prev.column <= EMPTY_COLUMN_BREAK) {
      continue
    }
    blocks.push({
      minRow: prev.row,
      minCol: cells[start].column,
      maxCol: prev.column,
      cells: cells.slice(start, i),
    })
    start = i
  }
}

// 行で分けた後に列を分けると、片側にだけ空行が現れることがある。
// 各部分を再度調べる。遠い列まで空セルを生成せず、配置済みのセルだけを扱う。
function partitionBlocks(sortedCells: Cell[]): CellBlock[] {
  const blocks: CellBlock[] = []
  const pending = [sortedCells]
  while (pending.length > 0) {
    const cells = pending.pop()!
    let start = 0
    for (let i = 1; i <= cells.length; i++) {
      if (i < cells.length && cells[i].row - cells[i - 1].row < 2) continue

      const band = cells.slice(start, i)
      start = i
      const columns = [...new Set(band.map(cell => cell.column))].sort((a, b) => a - b)
      const segmentByColumn = new Map<number, number>()
      const segments: Cell[][] = [[]]
      for (let j = 0; j < columns.length; j++) {
        if (j > 0 && columns[j] - columns[j - 1] > EMPTY_COLUMN_BREAK) segments.push([])
        segmentByColumn.set(columns[j], segments.length - 1)
      }

      if (segments.length > 1) {
        for (const cell of band) segments[segmentByColumn.get(cell.column)!].push(cell)
        for (const segment of segments) pending.push(segment)
      } else {
        appendBlock(blocks, band, columns[0], columns[columns.length - 1])
      }
    }
  }
  return blocks
}

function renderCellBlock(block: CellBlock): EmittedBlock[] {
  if (block.minCol === block.maxCol) {
    const lines: string[] = []
    for (const cell of block.cells) {
      if (needsFenceAsStandalone(cell.value)) {
        for (const line of formatFencedBlock(cell.value)) lines.push(line)
      } else {
        lines.push(cell.value)
      }
    }
    return [
      {
        startRow: block.minRow,
        startCol: block.minCol,
        rowSpan: block.cells.length,
        lines,
      },
    ]
  }

  const width = block.maxCol - block.minCol + 1
  const inline = new Map<number, Cell[]>()
  const detached: Cell[] = []
  for (const cell of block.cells) {
    if (/[\r\n]/.test(cell.value)) {
      detached.push(cell)
    } else {
      const row = inline.get(cell.row)
      if (row) row.push(cell)
      else inline.set(cell.row, [cell])
    }
  }

  // 表は先頭行から維持し、2行目が区切り行に見える場合は実データを別途出力する。
  const first = block.minRow
  const second = inline.get(first + 1)
  if (second?.length === width && second.every(cell => SEPARATOR_CELL.test(cell.value))) {
    for (const cell of second) detached.push(cell)
    inline.delete(first + 1)
  }

  const emitted: EmittedBlock[] = []
  if (inline.size > 0) {
    // 表全体の二次元配列を作らず、行ごとに必要な縦棒だけを補う。
    const lines: string[] = []
    for (const [row, cells] of inline) {
      while (lines.length < row - first) lines.push('|'.repeat(width + 1))
      let line = '|'
      let column = block.minCol
      for (const cell of cells) {
        line += '|'.repeat(cell.column - column) + escapeTableCell(cell.value) + '|'
        column = cell.column + 1
      }
      lines.push(line + '|'.repeat(block.maxCol + 1 - column))
    }
    emitted.push({ startRow: first, startCol: block.minCol, rowSpan: lines.length, lines })
  }

  detached.sort((a, b) => a.column - b.column || a.row - b.row)
  for (const cell of detached) {
    emitted.push({
      startRow: cell.row,
      startCol: cell.column,
      rowSpan: 1,
      lines: formatFencedBlock(cell.value),
    })
  }

  return emitted
}

export function stringifyYtl(sheet: Sheet): string {
  const cells = extractValidatedCells(sheet)
  if (cells.length === 0) {
    return '@ver 0'
  }

  const blocks = partitionBlocks(cells)
  blocks.sort((a, b) => a.minRow - b.minRow || a.minCol - b.minCol)

  const emittedBlocks = blocks.flatMap(renderCellBlock)
  const outputLines: string[] = ['@ver 0']

  let cursorRow = -1
  let cursorCol = -1

  for (const block of emittedBlocks) {
    outputLines.push('')
    if (block.startRow !== cursorRow || block.startCol !== cursorCol) {
      outputLines.push(formatCoord(block.startRow, block.startCol))
    }
    for (const line of block.lines) outputLines.push(line)
    cursorRow = block.startRow + block.rowSpan
    cursorCol = block.startCol
  }

  return outputLines.join('\n')
}
