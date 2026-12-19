import type { AttributeImport } from '../../models/attribute-dictionary'
import type { Sheet, SpecElement } from '../../models/sheet'
import type { TableDefinition } from '../../models/table'
import { SpecParseError, SpecSerializeError, type SpecCodec } from '../spec-codec'

let nextCodecId = 1

export interface FakeSpecCodecOptions {
  /** 事前に登録しておく「テキスト → Sheet」の対応表。 */
  readonly initialEntries?: Readonly<Record<string, Sheet>>
  /** 文字列や Error を返すか例外を投げると、parse は SpecParseError を送出する。 */
  readonly failOnParse?: (text: string) => string | Error | undefined
  /** 文字列や Error を返すか例外を投げると、serialize は SpecSerializeError を送出する。 */
  readonly failOnSerialize?: (sheet: Sheet) => string | Error | undefined
}

function checkFailure(
  runHook: () => string | Error | undefined,
  ErrorType: typeof SpecParseError | typeof SpecSerializeError,
): void {
  let failure: string | Error | undefined
  try {
    failure = runHook()
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : cause
    throw new ErrorType(typeof message === 'string' ? message : 'Fake codec hook failed', { cause })
  }

  if (failure instanceof Error) throw new ErrorType(failure.message, { cause: failure })
  if (failure !== undefined) throw new ErrorType(failure)
}

function cloneElement(element: SpecElement): SpecElement {
  return {
    value: element.value,
    attributes: { ...element.attributes },
    ...(element.id !== undefined ? { id: element.id } : {}),
    placement: { ...element.placement },
  }
}

function cloneAttributeImport(entry: AttributeImport): AttributeImport {
  return {
    dictionary: entry.dictionary,
    attributes: entry.attributes === '*' ? '*' : [...entry.attributes],
  }
}

function cloneTable(table: TableDefinition): TableDefinition {
  return {
    id: table.id,
    fields: table.fields.map((field) => ({
      id: field.id,
      attributes: { ...field.attributes },
      ...(field.headerElementId !== undefined ? { headerElementId: field.headerElementId } : {}),
    })),
    records: table.records.map((record) => ({
      id: record.id,
      cells: { ...record.cells },
    })),
    ...(table.recordIdField !== undefined ? { recordIdField: table.recordIdField } : {}),
  }
}

function cloneSheet(sheet: Sheet): Sheet {
  return {
    ...(sheet.attributeImports !== undefined
      ? { attributeImports: sheet.attributeImports.map(cloneAttributeImport) }
      : {}),
    elements: sheet.elements.map(cloneElement),
    ...(sheet.tables !== undefined ? { tables: sheet.tables.map(cloneTable) } : {}),
  }
}

/**
 * テスト専用のインメモリ Fake SpecCodec を生成する。
 * 具体的な物理フォーマット（YAML / Markdown 等）やファイル I/O を持たず、
 * SpecCodec 契約の正常系・異常系を検証するためのテスト基盤として利用する。
 */
export function createFakeSpecCodec(options: FakeSpecCodecOptions = {}): SpecCodec {
  const store = new Map<string, Sheet>()
  const codecId = nextCodecId++
  let sequence = 0

  if (options.initialEntries !== undefined) {
    for (const [text, sheet] of Object.entries(options.initialEntries)) {
      store.set(text, cloneSheet(sheet))
    }
  }

  return {
    parse(text: string): Sheet {
      checkFailure(() => options.failOnParse?.(text), SpecParseError)

      const stored = store.get(text)
      if (stored === undefined) {
        throw new SpecParseError(`Unknown fake spec text: ${JSON.stringify(text)}`)
      }

      return cloneSheet(stored)
    },

    serialize(sheet: Sheet): string {
      checkFailure(() => options.failOnSerialize?.(sheet), SpecSerializeError)

      let token: string
      do {
        sequence += 1
        token = `fake-spec:${codecId}:${sequence}`
      } while (store.has(token))

      store.set(token, cloneSheet(sheet))
      return token
    },
  }
}
