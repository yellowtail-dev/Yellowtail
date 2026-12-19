import { createSheet, type Sheet, type SpecElement } from '../models/sheet'

export class YtlParseError extends Error {
  readonly line: number
  readonly reason: string

  constructor(line: number, reason: string) {
    super(`${line}行目: ${reason}`)
    this.name = 'YtlParseError'
    this.line = line
    this.reason = reason
  }
}

function parseColumn(col: string, line: number): number {
  let result = 0
  for (let i = 0; i < col.length; i++) {
    const code = col.charCodeAt(i)
    result = result * 26 + (code >= 97 ? code - 96 : code - 64)
    if (!Number.isSafeInteger(result)) {
      throw new YtlParseError(line, '列番号が安全な整数の範囲を超えています')
    }
  }
  return result - 1
}

function parseTableRow(line: string, lineNumber: number): string[] {
  const cells: string[] = []
  let current = ''
  let closed = false

  for (let i = 1; i < line.length; i++) {
    const ch = line[i]
    if (ch === '\\') {
      const next = line[i + 1]
      if (next === '|' || next === '\\') {
        current += next
        i++
        continue
      }
      throw new YtlParseError(lineNumber, '表内で未知のエスケープが使われています')
    }
    if (ch === '|') {
      cells.push(current)
      current = ''
      if (i === line.length - 1) {
        closed = true
      }
      continue
    }
    current += ch
  }

  if (!closed) {
    throw new YtlParseError(lineNumber, '表の行が縦棒で閉じていません')
  }

  return cells
}

function decodeJsonString(raw: string, lineNumber: number): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new YtlParseError(lineNumber, 'json-string ブロックのJSON文字列が不正です')
  }
  if (typeof parsed !== 'string') {
    throw new YtlParseError(lineNumber, 'json-string ブロックの内容はJSON文字列である必要があります')
  }
  return parsed
}

export function parseYtl(text: string): Sheet {
  const separatorCell = /^[ \t]*:?-{3,}:?[ \t]*$/
  const versionPrefix = /^@ver(?:[ \t]|$)/
  const versionLine = /^@ver[ \t]+(\S+)$/
  const coordinate = /^@([A-Za-z]+)([1-9][0-9]*)$/
  const fencePrefix = /^`{3,}/

  if (text.startsWith('\uFEFF')) {
    throw new YtlParseError(1, 'ファイル先頭のBOMは文字コードの復号時に取り除いてください')
  }

  const lines = text.split(/\r\n|\n/)
  // ブロック本文も含め、物理行の分割後に残ったCRだけを拒否する。
  const crIndex = lines.findIndex(line => line.includes('\r'))
  if (crIndex !== -1) {
    throw new YtlParseError(crIndex + 1, '単独のCRがあります。改行にはLFまたはCRLFを使用してください')
  }
  const elements: SpecElement[] = []
  const occupied = new Set<string>()

  let cursorRow = 0
  let cursorCol = 0
  let seenContent = false
  let seenVer = false
  let tableState: { rowCount: number; headerCols: number } | null = null

  const placeCell = (row: number, column: number, value: string, lineNumber: number): void => {
    if (value === '') {
      return
    }
    if (!Number.isSafeInteger(row + 1) || !Number.isSafeInteger(column + 1)) {
      throw new YtlParseError(lineNumber, '配置先が安全な整数の範囲を超えています')
    }
    const key = `${row},${column}`
    if (occupied.has(key)) {
      throw new YtlParseError(lineNumber, '同じセルに複数の値が割り当てられています')
    }
    occupied.add(key)
    elements.push({
      value,
      attributes: {},
      placement: { row, column },
    })
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const lineNumber = i + 1

    if (line === '') {
      tableState = null
      continue
    }

    if (line.startsWith('@')) {
      tableState = null

      if (versionPrefix.test(line)) {
        if (seenVer) {
          throw new YtlParseError(lineNumber, '@ver は重複して指定できません')
        }
        if (seenContent) {
          throw new YtlParseError(lineNumber, '@ver は冒頭の空行を除く先頭にのみ指定できます')
        }
        const verMatch = versionLine.exec(line)
        if (!verMatch) {
          throw new YtlParseError(lineNumber, '@ver の指定が不正です')
        }
        if (verMatch[1] !== '0') {
          throw new YtlParseError(lineNumber, '未知の形式番号です')
        }
        seenVer = true
        seenContent = true
        continue
      }

      seenContent = true
      const coordMatch = coordinate.exec(line)
      if (!coordMatch) {
        if (/^@[A-Za-z]+$/.test(line)) {
          throw new YtlParseError(lineNumber, '未知の命令です')
        }
        throw new YtlParseError(lineNumber, '不正な座標です')
      }

      const col = parseColumn(coordMatch[1], lineNumber)
      const row = Number(coordMatch[2])
      if (!Number.isSafeInteger(row)) {
        throw new YtlParseError(lineNumber, '座標が安全な整数の範囲を超えています')
      }
      cursorCol = col
      cursorRow = row - 1
      continue
    }

    seenContent = true

    const fenceMatch = fencePrefix.exec(line)
    if (fenceMatch) {
      tableState = null
      const fence = fenceMatch[0]
      const kind = line.slice(fence.length)
      if (kind !== '' && kind !== 'crlf' && kind !== 'json-string') {
        throw new YtlParseError(lineNumber, '未知のブロック種別です')
      }

      let closeIndex = -1
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j] === fence) {
          closeIndex = j
          break
        }
      }
      if (closeIndex === -1) {
        throw new YtlParseError(lineNumber, 'ブロックが閉じられていません')
      }

      const contentLines = lines.slice(i + 1, closeIndex)
      const value =
        kind === 'json-string'
          ? decodeJsonString(contentLines.join('\n'), lineNumber)
          : contentLines.join(kind === 'crlf' ? '\r\n' : '\n')

      placeCell(cursorRow, cursorCol, value, lineNumber)
      cursorRow++
      i = closeIndex
      continue
    }

    if (line.length >= 2 && line.startsWith('|') && line.endsWith('|')) {
      const cells = parseTableRow(line, lineNumber)
      if (tableState === null) {
        tableState = { rowCount: 1, headerCols: cells.length }
      } else if (tableState.rowCount === 1) {
        tableState.rowCount = 2
        if (
          cells.length === tableState.headerCols &&
          cells.every((cell) => separatorCell.test(cell))
        ) {
          continue
        }
      } else {
        tableState.rowCount += 1
      }

      for (let colOffset = 0; colOffset < cells.length; colOffset++) {
        placeCell(cursorRow, cursorCol + colOffset, cells[colOffset], lineNumber)
      }
      cursorRow++
      continue
    }

    tableState = null
    placeCell(cursorRow, cursorCol, line, lineNumber)
    cursorRow++
  }

  return createSheet(elements)
}
