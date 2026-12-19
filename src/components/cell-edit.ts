import { makeCellKey } from '../core/cell-map'

/** textarea の選択位置は CRLF も1文字と数える。変更範囲の前後は原文から復元する。 */
export function editCellText(previous: string, value: string, caret: number): string {
  const breaks = previous.match(/\r\n?|\n/g) ?? []
  const normalized = previous.replace(/\r\n?/g, '\n')
  if (value === normalized) return previous
  const eol = breaks.every(b => b === breaks[0]) ? breaks[0] ?? '\n' : '\n'

  let end = normalized.length
  let nextEnd = value.length
  while (nextEnd > caret && end > 0 && normalized[end - 1] === value[nextEnd - 1]) {
    end--
    nextEnd--
  }
  let start = 0
  while (start < end && start < caret && normalized[start] === value[start]) start++

  const suffixCount = normalized.slice(end).split('\n').length - 1
  let index = 0
  const prefix = value.slice(0, start).replace(/\n/g, () => breaks[index++])
  const inserted = value.slice(start, nextEnd).replace(/\n/g, eol)
  index = breaks.length - suffixCount
  const suffix = value.slice(nextEnd).replace(/\n/g, () => breaks[index++])
  const tail = inserted + suffix
  // 単独 CR の直後に LF が続くと CRLF へ結合して行数が減るため、連続する先頭 LF を CR に揃える。
  return prefix.endsWith('\r')
    ? prefix + tail.replace(/^\n+/, match => '\r'.repeat(match.length))
    : prefix + tail
}

/** 確定された行の編集対象列だけを最新セルマップへ反映する。 */
export function applyEditedColumnChanges(
  current: Map<string, string>,
  nextRows: ReadonlyArray<Record<string, unknown>>,
  indexes: ReadonlyArray<number>,
  columnKey: string,
  colIndex: number,
): Map<string, string> {
  let next: Map<string, string> | null = null
  for (const rowIndex of indexes) {
    const row = nextRows[rowIndex]
    if (!row) continue
    const raw = Object.hasOwn(row, columnKey) ? row[columnKey] : ''
    const value = String(raw ?? '')
    const key = makeCellKey(rowIndex, colIndex)
    const previous = (next ?? current).get(key) ?? ''
    if (value === previous) continue
    if (next === null) next = new Map(current)
    if (value === '') {
      next.delete(key)
    } else {
      next.set(key, value)
    }
  }
  return next ?? current
}
