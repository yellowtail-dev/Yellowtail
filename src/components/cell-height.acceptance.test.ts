import { expect, it } from 'vitest'
import { DEFAULT_HEIGHT } from '../core/cell-map'
import { multilineRowHeights } from './cell-height'

it('行ごとに最多の行数を表示し、CRLFを1改行、空行も1行と数える', () => {
  const data = new Map([
    ['0-0', 'first\r\nsecond'], ['0-1', 'one'], ['1-0', 'a\n\nb'], ['1-1', 'a\nb'],
    ['2-0', 'one'], ['3-0', 'a\rb'], ['4-0', 'a\n'],
  ])
  expect(multilineRowHeights(data)).toEqual(new Map([
    [0, 2 * DEFAULT_HEIGHT], [1, 3 * DEFAULT_HEIGHT], [3, 2 * DEFAULT_HEIGHT], [4, 2 * DEFAULT_HEIGHT],
  ]))
  data.set('0-0', 'single')
  expect(multilineRowHeights(data).has(0)).toBe(false)
})
