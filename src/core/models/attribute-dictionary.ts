import type { Sheet } from './sheet'

export interface AttributeDefinition {
  key: string
  description?: string
}

export interface AttributeDictionary {
  id: string
  attributes: AttributeDefinition[]
}

/**
 * `attributes: '*'`は辞書内の全属性を取り込むglob import。
 * 配列を指定した場合は、列挙された属性だけを明示importする。
 */
export interface AttributeImport {
  dictionary: string
  attributes: '*' | string[]
}

export interface ResolvedAttribute {
  definition: AttributeDefinition
  /** 採用された定義の提供元となった辞書ID。 */
  source: string
}

export type AttributeValidationError =
  | { kind: 'unknown-dictionary'; dictionary: string }
  | { kind: 'unknown-attribute-import'; dictionary: string; key: string }
  | {
      kind: 'undefined-attribute'
      key: string
      elementId?: string
      tableId?: string
      fieldId?: string
    }

export interface AttributeResolution {
  attributes: Map<string, ResolvedAttribute>
  errors: AttributeValidationError[]
}

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * importを単一の属性スコープに解決する。
 *
 * 適用順序:
 * 1. glob importを宣言順に適用する。各globでは辞書のキーをUnicodeコードポイント順に展開し、後のglobが前の定義を上書きする。
 * 2. 明示importはその後に宣言順で適用する。明示importはglobより優先され、後の明示importが前の明示importを上書きする。
 */
export function resolveAttributeImports(
  imports: AttributeImport[],
  dictionaries: AttributeDictionary[],
): AttributeResolution {
  const byId = new Map(dictionaries.map((dictionary) => [dictionary.id, dictionary]))
  const attributes = new Map<string, ResolvedAttribute>()
  const errors: AttributeValidationError[] = []

  const globs = imports.filter((entry) => entry.attributes === '*')
  const explicits = imports.filter((entry) => entry.attributes !== '*')

  for (const entry of [...globs, ...explicits]) {
    const dictionary = byId.get(entry.dictionary)
    if (dictionary === undefined) {
      errors.push({ kind: 'unknown-dictionary', dictionary: entry.dictionary })
      continue
    }

    const definitions = new Map(
      dictionary.attributes.map((definition) => [definition.key, definition]),
    )
    const keys =
      entry.attributes === '*' ? [...definitions.keys()].sort(compareKeys) : entry.attributes

    for (const key of keys) {
      const definition = definitions.get(key)
      if (definition === undefined) {
        errors.push({ kind: 'unknown-attribute-import', dictionary: dictionary.id, key })
        continue
      }
      attributes.set(key, { definition, source: dictionary.id })
    }
  }

  return { attributes, errors }
}

/**
 * ElementやTableのFieldで使うすべての属性キーが、Sheetのimport解決結果に
 * 定義されているか検証する。未定義の属性はエラーとする。
 */
export function validateSheetAttributes(
  sheet: Sheet,
  dictionaries: AttributeDictionary[],
): AttributeValidationError[] {
  const resolution = resolveAttributeImports(sheet.attributeImports ?? [], dictionaries)
  const errors = [...resolution.errors]

  for (const element of sheet.elements) {
    for (const key of Object.keys(element.attributes)) {
      if (!resolution.attributes.has(key)) {
        errors.push({ kind: 'undefined-attribute', key, elementId: element.id })
      }
    }
  }

  for (const table of sheet.tables ?? []) {
    for (const field of table.fields) {
      for (const key of Object.keys(field.attributes)) {
        if (!resolution.attributes.has(key)) {
          errors.push({ kind: 'undefined-attribute', key, tableId: table.id, fieldId: field.id })
        }
      }
    }
  }

  return errors
}
