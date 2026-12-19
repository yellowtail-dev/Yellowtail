import { describe, expect, it } from 'vitest'
import {
  createSheet,
  findDuplicateElementIds,
  moveElement,
  type SpecElement,
} from './sheet'

function createElement(overrides: Partial<SpecElement> = {}): SpecElement {
  return {
    value: 'Login succeeds',
    attributes: { type: 'test-result' },
    id: 'element-1',
    placement: { row: 1, column: 2 },
    ...overrides,
  }
}

describe('Sheet / SpecElement model', () => {
  it('keeps a normal element in the sheet', () => {
    const element = createElement()

    expect(createSheet([element])).toEqual({ elements: [element] })
  })

  it('keeps an empty element when it has semantic information', () => {
    const element = createElement({ value: '', attributes: { required: 'true' } })

    expect(createSheet([element])).toEqual({ elements: [element] })
  })

  it('does not materialize a completely meaningless empty cell', () => {
    const element = createElement({ value: '', attributes: {}, id: undefined })

    expect(createSheet([element])).toEqual({ elements: [] })
  })

  it('detects duplicate explicit ids within a sheet', () => {
    const sheet = createSheet([
      createElement({ id: 'case-1' }),
      createElement({ id: 'case-1', placement: { row: 2, column: 0 } }),
      createElement({ id: 'case-2', placement: { row: 3, column: 0 } }),
      createElement({ id: 'case-1', placement: { row: 4, column: 0 } }),
      createElement({ id: undefined, placement: { row: 5, column: 0 } }),
    ])

    expect(findDuplicateElementIds(sheet)).toEqual(['case-1'])
  })

  it('changes placement without changing semantic information', () => {
    const element = createElement()
    const moved = moveElement(element, { row: 8, column: 13 })

    expect(moved).toEqual({
      value: element.value,
      attributes: element.attributes,
      id: element.id,
      placement: { row: 8, column: 13 },
    })
    expect(moved.value).toBe(element.value)
    expect(moved.attributes).toEqual(element.attributes)
    expect(moved.id).toBe(element.id)
    expect(element.placement).toEqual({ row: 1, column: 2 })
  })
})
