import { describe, expect, it } from 'vitest'
import {
  getYellowtailRowValue,
  parseLegacySpecDraft,
  parseMarkdownTableToJson,
  stringifyJsonToMarkdownTable,
} from './yellowtail-engine'

describe('yellowtail-engine prototype-safe table handling (#78)', () => {
  it('parseMarkdownTableToJson keeps __proto__ and Object.prototype header names as own properties', () => {
    const markdown = [
      '| x | __proto__ | constructor | toString |',
      '| --- | --- | --- | --- |',
      '| b | y | c | t |',
    ].join('\n')

    const rows = parseMarkdownTableToJson(markdown)
    expect(rows).toHaveLength(1)
    expect(Object.getPrototypeOf(rows[0])).toBeNull()
    expect(Object.keys(rows[0])).toEqual(['x', '__proto__', 'constructor', 'toString'])
    expect(Object.hasOwn(rows[0], '__proto__')).toBe(true)
    expect(rows[0]['x']).toBe('b')
    expect(rows[0]['__proto__']).toBe('y')
    expect(rows[0]['constructor']).toBe('c')
    expect(rows[0]['toString']).toBe('t')
  })

  it('parseLegacySpecDraft keeps __proto__ column values and treats all-blank __proto__ table as empty', () => {
    const valid = parseLegacySpecDraft('|x|__proto__|\n|---|---|\n|b|y|')
    expect(valid.status).toBe('ok')
    if (valid.status === 'ok') {
      expect(valid.headers).toEqual(['x', '__proto__'])
      expect(Object.hasOwn(valid.rows[0], '__proto__')).toBe(true)
      expect(valid.rows[0]['x']).toBe('b')
      expect(valid.rows[0]['__proto__']).toBe('y')
    }

    const blank = parseLegacySpecDraft('|x|__proto__|\n|---|---|\n| | |')
    expect(blank.status).toBe('empty')
  })

  it('stringifyJsonToMarkdownTable preserves __proto__ column, explicit header order, and ignores inherited properties', () => {
    const parsed = parseLegacySpecDraft('|x|__proto__|\n|---|---|\n|b|y|')
    expect(parsed.status).toBe('ok')
    if (parsed.status === 'ok') {
      const markdown = stringifyJsonToMarkdownTable(parsed.rows)
      expect(markdown).toBe('| x | __proto__ |\n| --- | --- |\n| b | y |')
    }

    const numericOrder = parseLegacySpecDraft('| x | 1 | 0 |\n| --- | --- | --- |\n| a | b | c |')
    expect(numericOrder.status).toBe('ok')
    if (numericOrder.status === 'ok') {
      expect(stringifyJsonToMarkdownTable(numericOrder.rows, numericOrder.headers)).toBe(
        '| x | 1 | 0 |\n| --- | --- | --- |\n| a | b | c |',
      )
    }

    const plainRow = { x: 'b' }
    expect(getYellowtailRowValue(plainRow, '__proto__')).toBe('')
    expect(getYellowtailRowValue(plainRow, 'toString')).toBe('')
    expect(stringifyJsonToMarkdownTable([plainRow], ['x', '__proto__', 'toString'])).toBe(
      '| x | __proto__ | toString |\n| --- | --- | --- |\n| b |  |  |',
    )
  })
})
