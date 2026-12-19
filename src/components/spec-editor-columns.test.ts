import { describe, expect, it } from 'vitest'
import { DEFAULT_WIDTH, GRID_ROW_HEADER_COL_KEY, makeCellKey } from '../core/cell-map'
import {
  ROW_NUMBER_KEY,
  buildGridColumnSpecs,
  buildGridRows,
  buildRdgColumnWidths,
  columnWidthsToColWidths,
  gridColumnKey,
  parseGridColumnIndex,
  toExcelColumnName,
} from './spec-editor-columns'

describe('spec-editor-columns', () => {
  it('converts 0-based indices to Excel-style column labels', () => {
    expect(toExcelColumnName(0)).toBe('A')
    expect(toExcelColumnName(25)).toBe('Z')
    expect(toExcelColumnName(26)).toBe('AA')
    expect(toExcelColumnName(27)).toBe('AB')
    expect(toExcelColumnName(51)).toBe('AZ')
    expect(toExcelColumnName(52)).toBe('BA')
    expect(toExcelColumnName(701)).toBe('ZZ')
    expect(toExcelColumnName(702)).toBe('AAA')
  })

  it('parses only canonical col:<index> keys within bounds', () => {
    expect(parseGridColumnIndex('col:0', 3)).toBe(0)
    expect(parseGridColumnIndex('col:2', 3)).toBe(2)
    expect(parseGridColumnIndex('col:3', 3)).toBeNull()
    expect(parseGridColumnIndex('col:01', 10)).toBeNull()
    expect(parseGridColumnIndex('col:-1', 10)).toBeNull()
    expect(parseGridColumnIndex('__rowNumber', 10)).toBeNull()
    expect(parseGridColumnIndex('ID', 10)).toBeNull()
  })

  it('builds column specs independently of cell content and clamps invalid counts', () => {
    expect(buildGridColumnSpecs(0)).toEqual([])
    expect(buildGridColumnSpecs(-5)).toEqual([])
    expect(buildGridColumnSpecs(2.9)).toEqual([
      { index: 0, key: 'col:0', label: 'A' },
      { index: 1, key: 'col:1', label: 'B' },
    ])
  })

  it('builds grid rows keyed by col:<index> even when row 0 has duplicate, empty, or reserved names', () => {
    const data = new Map([
      [makeCellKey(0, 0), '__proto__'],
      [makeCellKey(0, 1), '__rowNumber'],
      [makeCellKey(0, 2), 'col:0'],
      [makeCellKey(0, 3), ''],
      [makeCellKey(1, 0), 'TC-001'],
    ])
    const rows = buildGridRows(data, 2, 4)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toEqual({
      __rowNumber: '1',
      'col:0': '__proto__',
      'col:1': '__rowNumber',
      'col:2': 'col:0',
      'col:3': '',
    })
    expect(rows[1]).toEqual({
      __rowNumber: '2',
      'col:0': 'TC-001',
      'col:1': '',
      'col:2': '',
      'col:3': '',
    })
  })

  it('maps column widths between numeric column indices and col:<index> keys', () => {
    const widths = new Map<number, number>([
      [GRID_ROW_HEADER_COL_KEY, 64],
      [0, 140],
      [2, 220],
    ])
    const rdg = buildRdgColumnWidths(widths, 3)
    expect(rdg.get(ROW_NUMBER_KEY)).toEqual({ type: 'resized', width: 64 })
    expect(rdg.get(gridColumnKey(0))).toEqual({ type: 'resized', width: 140 })
    expect(rdg.get(gridColumnKey(1))).toEqual({ type: 'resized', width: DEFAULT_WIDTH })
    expect(rdg.get(gridColumnKey(2))).toEqual({ type: 'resized', width: 220 })

    const restored = columnWidthsToColWidths(rdg, 3)
    expect(restored.get(GRID_ROW_HEADER_COL_KEY)).toBe(64)
    expect(restored.get(0)).toBe(140)
    expect(restored.get(1)).toBe(DEFAULT_WIDTH)
    expect(restored.get(2)).toBe(220)
  })
})
