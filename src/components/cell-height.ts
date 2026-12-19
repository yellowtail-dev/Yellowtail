import { DEFAULT_HEIGHT } from '../core/cell-map'

/** 表示用の最小高だけを求め、手動の行高や編集履歴には書き込まない。 */
export function multilineRowHeights(data: ReadonlyMap<string, string>) {
  const heights = new Map<number, number>()
  for (const [key, value] of data) {
    const breaks = value.match(/\r\n?|\n/g)
    if (!breaks) continue
    const row = Number(key.slice(0, key.indexOf('-')))
    const height = (breaks.length + 1) * DEFAULT_HEIGHT
    heights.set(row, Math.max(heights.get(row) ?? 0, height))
  }
  return heights
}
