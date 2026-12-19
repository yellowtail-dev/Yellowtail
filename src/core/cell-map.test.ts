import { describe, expect, it } from 'vitest'
import {
  cellMapToYellowtailRows,
  makeCellKey,
  padColumnHeaders,
  yellowtailRowsToCellMap,
} from './cell-map'

describe('cellMapToYellowtailRows', () => {
  it('omit rows where every cell is empty', () => {
    const headers = ['a', 'b']
    const data = new Map<string, string>()
    data.set(makeCellKey(0, 0), 'top')
    data.set(makeCellKey(5, 1), 'deep')
    const rows = cellMapToYellowtailRows(data, headers)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toEqual({ a: 'top', b: '' })
    expect(rows[1]).toEqual({ a: '', b: 'deep' })
  })

  it('returns empty array when map has no in-range keys', () => {
    const headers = ['a']
    expect(cellMapToYellowtailRows(new Map(), headers)).toEqual([])
  })

  it('stores __proto__ and Object.prototype keys as own properties without losing values', () => {
    const headers = ['x', '__proto__', 'toString']
    const data = new Map<string, string>([
      [makeCellKey(0, 0), 'b'],
      [makeCellKey(0, 1), 'y'],
      [makeCellKey(0, 2), 't'],
    ])
    const rows = cellMapToYellowtailRows(data, headers)
    expect(rows).toHaveLength(1)
    expect(Object.keys(rows[0])).toEqual(['x', '__proto__', 'toString'])
    expect(Object.hasOwn(rows[0], '__proto__')).toBe(true)
    expect(rows[0]['x']).toBe('b')
    expect(rows[0]['__proto__']).toBe('y')
    expect(rows[0]['toString']).toBe('t')
  })
})

describe('yellowtailRowsToCellMap', () => {
  it('reads own __proto__ values and ignores inherited Object.prototype properties', () => {
    const ownRow = Object.create(null) as Record<string, string>
    ownRow['x'] = 'b'
    ownRow['__proto__'] = 'y'
    const ownMap = yellowtailRowsToCellMap([ownRow], ['x', '__proto__'])
    expect(ownMap.get(makeCellKey(0, 0))).toBe('b')
    expect(ownMap.get(makeCellKey(0, 1))).toBe('y')

    const plainMap = yellowtailRowsToCellMap([{ x: 'b' }], ['x', '__proto__', 'toString'])
    expect(plainMap.get(makeCellKey(0, 0))).toBe('b')
    expect(plainMap.has(makeCellKey(0, 1))).toBe(false)
    expect(plainMap.has(makeCellKey(0, 2))).toBe(false)
  })
})

describe('padColumnHeaders', () => {
  it('avoids duplicate col_N names when existing headers already use them', () => {
    expect(padColumnHeaders(['x', 'col_2'], 5)).toEqual(['x', 'col_2', 'col_3', 'col_4', 'col_5'])
  })
})
