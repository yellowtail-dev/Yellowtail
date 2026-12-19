import type { SpecRow } from './models/spec-table'

export type YellowtailRow = SpecRow

function createYellowtailRow(): YellowtailRow {
  return Object.create(null) as YellowtailRow
}

export function getYellowtailRowValue(row: YellowtailRow, header: string): string {
  if (!Object.hasOwn(row, header)) {
    return ''
  }
  const value = row[header]
  return value === undefined || value === null ? '' : String(value)
}

function normalizeLines(markdown: string): string[] {
  return markdown
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

function isTableLine(line: string): boolean {
  return line.startsWith('|')
}

function isSeparatorLine(line: string): boolean {
  const cells = splitMarkdownRow(line)
  if (cells.length === 0) {
    return false
  }

  return cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()))
}

function splitMarkdownRow(line: string): string[] {
  const trimmed = line.trim()
  if (!trimmed.startsWith('|')) {
    return []
  }

  const core = trimmed.endsWith('|') ? trimmed.slice(1, -1) : trimmed.slice(1)
  const cells: string[] = []
  let current = ''
  let escaped = false

  for (let i = 0; i < core.length; i += 1) {
    const ch = core[i]
    if (escaped) {
      current += ch
      escaped = false
      continue
    }

    if (ch === '\\') {
      escaped = true
      continue
    }

    if (ch === '|') {
      cells.push(current.trim())
      current = ''
      continue
    }

    current += ch
  }

  if (escaped) {
    current += '\\'
  }
  cells.push(current.trim())

  return cells
}

function escapeCell(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

export function parseMarkdownTableToJson(markdown: string): YellowtailRow[] {
  const lines = normalizeLines(markdown)
  if (lines.length < 2) {
    return []
  }

  const firstTableLineIndex = lines.findIndex(isTableLine)
  if (firstTableLineIndex < 0 || firstTableLineIndex + 1 >= lines.length) {
    return []
  }

  const headerLine = lines[firstTableLineIndex]
  const separatorLine = lines[firstTableLineIndex + 1]
  if (!isSeparatorLine(separatorLine)) {
    return []
  }

  const headers = splitMarkdownRow(headerLine).map((header) => header.trim())
  if (headers.length === 0 || headers.some((header) => header.length === 0)) {
    return []
  }

  const rows: YellowtailRow[] = []
  for (let i = firstTableLineIndex + 2; i < lines.length; i += 1) {
    const line = lines[i]
    if (!isTableLine(line)) {
      break
    }

    const cells = splitMarkdownRow(line)
    const row = createYellowtailRow()
    for (let col = 0; col < headers.length; col += 1) {
      row[headers[col]] = cells[col] ?? ''
    }
    rows.push(row)
  }

  return rows
}

export type LegacySpecDraftParseResult =
  | { status: 'not-found' }
  | { status: 'ok'; headers: string[]; rows: YellowtailRow[] }
  | { status: 'empty' | 'invalid' | 'partial'; reason: string }

/**
 * 旧 `.spec` 下書きを厳格に解釈し、未登録・空・不正・部分読み込みを区別する。
 * 既存の `normalizeLines` / `isTableLine` / `isSeparatorLine` / `splitMarkdownRow` を共有する。
 */
export function parseLegacySpecDraft(raw: string | null): LegacySpecDraftParseResult {
  if (raw === null) {
    return { status: 'not-found' }
  }

  if (raw.trim().length === 0) {
    return {
      status: 'empty',
      reason: '保存済みの下書きが空のため読み込めませんでした。',
    }
  }

  const lines = normalizeLines(raw)
  if (lines.length < 2) {
    return {
      status: 'invalid',
      reason: '下書きを Markdown 表として解釈できませんでした。',
    }
  }

  if (!isTableLine(lines[0])) {
    if (lines.some(isTableLine)) {
      return {
        status: 'partial',
        reason: '表以外の行が含まれているため、データ欠落を防ぐために読み込みを中止しました。',
      }
    }
    return {
      status: 'invalid',
      reason: '下書きを Markdown 表として解釈できませんでした。',
    }
  }

  const headers = splitMarkdownRow(lines[0]).map((header) => header.trim())
  if (headers.length === 0 || headers.some((header) => header.length === 0)) {
    return {
      status: 'invalid',
      reason: '表の見出しが不正なため読み込めませんでした。',
    }
  }

  if (new Set(headers).size !== headers.length) {
    return {
      status: 'partial',
      reason: '重複する見出し列があるため、データ欠落を防ぐために読み込みを中止しました。',
    }
  }

  if (!isTableLine(lines[1]) || !isSeparatorLine(lines[1])) {
    return {
      status: 'invalid',
      reason: '表の区切り行が不正なため読み込めませんでした。',
    }
  }

  const separatorCells = splitMarkdownRow(lines[1])
  if (separatorCells.length !== headers.length) {
    return {
      status: 'partial',
      reason: '区切り行の列数が見出しと一致しないため、データ欠落を防ぐために読み込みを中止しました。',
    }
  }

  if (lines.length === 2) {
    return {
      status: 'invalid',
      reason: '見出しのみの表のため読み込めませんでした。',
    }
  }

  const rows: YellowtailRow[] = []
  for (let i = 2; i < lines.length; i += 1) {
    const line = lines[i]
    if (!isTableLine(line)) {
      return {
        status: 'partial',
        reason: '表の途中に非表行が含まれているため、データ欠落を防ぐために読み込みを中止しました。',
      }
    }

    const cells = splitMarkdownRow(line)
    if (cells.length > headers.length) {
      return {
        status: 'partial',
        reason: '列数が見出しを超過している行があるため、データ欠落を防ぐために読み込みを中止しました。',
      }
    }

    const row = createYellowtailRow()
    for (let col = 0; col < headers.length; col += 1) {
      row[headers[col]] = cells[col] ?? ''
    }
    rows.push(row)
  }

  const hasNonBlankCell = rows.some((row) =>
    headers.some((header) => getYellowtailRowValue(row, header).trim().length > 0),
  )
  if (!hasNonBlankCell) {
    return {
      status: 'empty',
      reason: 'データセルが空の表のため読み込めませんでした。',
    }
  }

  return { status: 'ok', headers, rows }
}

export function stringifyJsonToMarkdownTable(
  rows: YellowtailRow[],
  headers?: readonly string[],
): string {
  if (rows.length === 0) {
    return ''
  }

  const resolvedHeaders = headers ? [...headers] : Object.keys(rows[0])
  if (resolvedHeaders.length === 0) {
    return ''
  }

  const headerLine = `| ${resolvedHeaders.map(escapeCell).join(' | ')} |`
  const separatorLine = `| ${resolvedHeaders.map(() => '---').join(' | ')} |`
  const dataLines = rows.map((row) => {
    const cells = resolvedHeaders.map((header) => escapeCell(getYellowtailRowValue(row, header)))
    return `| ${cells.join(' | ')} |`
  })

  return [headerLine, separatorLine, ...dataLines].join('\n')
}
