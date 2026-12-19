import type { AttributeImport } from './attribute-dictionary'
import type { TableDefinition } from './table'

export interface ElementPlacement {
  row: number
  column: number
}

/**
 * Elementは値、キーと値の組からなる属性、任意のユーザー定義IDで構成する。
 * 表示位置は見た目の情報であり、意味の正本にはしない。
 */
export interface SpecElement {
  value: string
  attributes: Record<string, string>
  id?: string
  placement: ElementPlacement
}

/** 1つの`.spec`ファイルを、ちょうど1つのSheetとして扱う。 */
export interface Sheet {
  attributeImports?: AttributeImport[]
  elements: SpecElement[]
  tables?: TableDefinition[]
}

/**
 * 値が空でも意味情報を持つElementは保持する。
 * 完全に空のセルは表示上の状態に過ぎないため、モデルには作成しない。
 */
export function isMaterializedElement(element: SpecElement): boolean {
  return (
    element.value !== '' ||
    element.id !== undefined ||
    Object.keys(element.attributes).length > 0
  )
}

export function createSheet(elements: SpecElement[]): Sheet {
  return {
    elements: elements.filter(isMaterializedElement),
  }
}

export function findDuplicateElementIds(sheet: Sheet): string[] {
  const seen = new Set<string>()
  const duplicates = new Set<string>()

  for (const element of sheet.elements) {
    if (element.id === undefined) continue

    if (seen.has(element.id)) {
      duplicates.add(element.id)
    } else {
      seen.add(element.id)
    }
  }

  return [...duplicates]
}

export function moveElement(
  element: SpecElement,
  placement: ElementPlacement,
): SpecElement {
  return {
    ...element,
    placement,
  }
}
