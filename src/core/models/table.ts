import { findDuplicateElementIds, type ElementPlacement, type Sheet, type SpecElement } from './sheet'

/**
 * Tableは既存Elementに重ねる構造で、Element IDだけを参照する。
 * 表示位置（座標）はTableの意味を決めず、Tableを解除してもElementは保持される。
 */
export interface TableField {
  id: string
  /** Tableが存在する間、このFieldの全Elementに適用する属性。 */
  attributes: Record<string, string>
  headerElementId?: string
}

export interface TableRecord {
  id: string
  /** fieldIdからelementIdへの対応。Fieldがない場合、そのRecordに対応Elementはない。 */
  cells: Record<string, string>
}

export interface TableDefinition {
  id: string
  fields: TableField[]
  records: TableRecord[]
  /** 値をRecord IDとして使うField。 */
  recordIdField?: string
}

export interface CellRange {
  top: number
  left: number
  bottom: number
  right: number
}

export interface CreateTableOptions {
  tableId: string
  /** 範囲の先頭行をField名の見出しとして扱う。 */
  range: CellRange
  recordIdField?: string
}

export interface TableRecordView {
  id: string
  values: Record<string, string>
}

function samePlacement(a: ElementPlacement, row: number, column: number): boolean {
  return a.row === row && a.column === column
}

function findTable(sheet: Sheet, tableId: string): TableDefinition {
  const table = sheet.tables?.find((candidate) => candidate.id === tableId)
  if (table === undefined) throw new Error(`Unknown table: ${tableId}`)
  return table
}

function findField(table: TableDefinition, fieldId: string): TableField {
  const field = table.fields.find((candidate) => candidate.id === fieldId)
  if (field === undefined) throw new Error(`Unknown field: ${table.id}.${fieldId}`)
  return field
}

function replaceTable(sheet: Sheet, table: TableDefinition): Sheet {
  return {
    ...sheet,
    tables: (sheet.tables ?? []).map((candidate) => (candidate.id === table.id ? table : candidate)),
  }
}

// JSON復元後の通常オブジェクトでも、継承したプロパティを列として扱わない。
function fieldValue(values: Record<string, string>, key: string): string | undefined {
  return Object.hasOwn(values, key) ? values[key] : undefined
}

function elementIdFor(tableId: string, recordId: string, fieldId: string): string {
  return `${tableId}/${recordId}/${fieldId}`
}

/**
 * 自由編集されている既存範囲をTableにする。範囲内のElementの値・属性・表示位置は維持し、
 * IDがないElementにだけIDを割り当てる。
 */
export function createTableFromRange(sheet: Sheet, options: CreateTableOptions): Sheet {
  const { tableId, range, recordIdField } = options
  if (sheet.tables?.some((table) => table.id === tableId)) {
    throw new Error(`Duplicate table id: ${tableId}`)
  }

  const usedIds = new Set<string>()
  for (const { id } of sheet.elements) {
    if (id === undefined) continue
    if (usedIds.has(id)) throw new Error(`Duplicate element id: ${id}`)
    usedIds.add(id)
  }
  const elements = [...sheet.elements]
  const at = (row: number, column: number) =>
    elements.findIndex((element) => samePlacement(element.placement, row, column))
  const ensureId = (index: number, id: string): string => {
    const existing = elements[index].id
    if (existing !== undefined) return existing
    if (usedIds.has(id)) throw new Error(`Duplicate element id: ${id}`)
    usedIds.add(id)
    elements[index] = { ...elements[index], id }
    return id
  }

  const fields: TableField[] = []
  const fieldColumns: number[] = []
  for (let column = range.left; column <= range.right; column += 1) {
    const index = at(range.top, column)
    const fieldId = index < 0 ? '' : elements[index].value.trim()
    if (fieldId === '') continue
    if (fields.some((field) => field.id === fieldId)) {
      throw new Error(`Duplicate field id: ${fieldId}`)
    }
    fields.push({
      id: fieldId,
      attributes: {},
      headerElementId: ensureId(index, `${tableId}/fields/${fieldId}`),
    })
    fieldColumns.push(column)
  }
  if (recordIdField !== undefined && !fields.some((field) => field.id === recordIdField)) {
    throw new Error(`Unknown record id field: ${recordIdField}`)
  }

  const records: TableRecord[] = []
  for (let row = range.top + 1; row <= range.bottom; row += 1) {
    const indexes = fieldColumns.map((column) => at(row, column))
    if (indexes.every((index) => index < 0)) continue

    let recordId = `R${records.length + 1}`
    if (recordIdField !== undefined) {
      const index = indexes[fields.findIndex((field) => field.id === recordIdField)]
      recordId = index < 0 ? '' : elements[index].value.trim()
      if (recordId === '') throw new Error(`Missing record id at row ${row}`)
    }
    if (records.some((record) => record.id === recordId)) {
      throw new Error(`Duplicate record id: ${recordId}`)
    }

    const cells: Record<string, string> = Object.create(null)
    fields.forEach((field, i) => {
      if (indexes[i] >= 0) cells[field.id] = ensureId(indexes[i], elementIdFor(tableId, recordId, field.id))
    })
    records.push({ id: recordId, cells })
  }

  return {
    ...sheet,
    elements,
    tables: [...(sheet.tables ?? []), { id: tableId, fields, records, recordIdField }],
  }
}

export function applyFieldAttributes(
  sheet: Sheet,
  tableId: string,
  fieldId: string,
  attributes: Record<string, string>,
): Sheet {
  const table = findTable(sheet, tableId)
  findField(table, fieldId)
  return replaceTable(sheet, {
    ...table,
    fields: table.fields.map((field) =>
      field.id === fieldId ? { ...field, attributes: { ...field.attributes, ...attributes } } : field,
    ),
  })
}

function fieldAttributesFor(table: TableDefinition, elementId: string): Record<string, string> {
  for (const record of table.records) {
    for (const field of table.fields) {
      if (fieldValue(record.cells, field.id) === elementId) return field.attributes
    }
  }
  return {}
}

/** Fieldの属性は既定値として扱い、Elementに直接設定された属性を優先する。 */
export function getEffectiveAttributes(sheet: Sheet, elementId: string): Record<string, string> {
  const element = sheet.elements.find((candidate) => candidate.id === elementId)
  if (element === undefined) throw new Error(`Unknown element: ${elementId}`)

  const fieldAttributes = (sheet.tables ?? []).map((table) => fieldAttributesFor(table, elementId))
  return Object.assign({}, ...fieldAttributes, element.attributes)
}

/** 座標ではなくElement IDを使ってRecordを読み取る。 */
export function readTableRecords(sheet: Sheet, tableId: string): TableRecordView[] {
  const table = findTable(sheet, tableId)
  const byId = new Map(sheet.elements.map((element) => [element.id, element]))
  return table.records.map((record) => {
    const values: Record<string, string> = Object.create(null)
    for (const field of table.fields) {
      const elementId = fieldValue(record.cells, field.id)
      values[field.id] = elementId === undefined ? '' : (byId.get(elementId)?.value ?? '')
    }
    return { id: record.id, values }
  })
}

/**
 * Recordを追加する。すべてのFieldにElementを作成し、値がないFieldもIDを持つEmpty Elementとする。
 * そのElementにはTable経由でFieldの属性も適用される。
 */
export function addTableRecord(
  sheet: Sheet,
  tableId: string,
  requestedId: string,
  values: Record<string, string> = {},
): Sheet {
  const table = findTable(sheet, tableId)
  const normalizeId = (id: string) => table.recordIdField === undefined ? id : id.trim()
  const recordId = normalizeId(requestedId)
  if (recordId.trim() === '') throw new Error('Missing record id')
  if (table.records.some((record) => normalizeId(record.id) === recordId)) {
    throw new Error(`Duplicate record id: ${recordId}`)
  }
  for (const fieldId of Object.keys(values)) findField(table, fieldId)
  if (table.recordIdField !== undefined) {
    const suppliedId = fieldValue(values, table.recordIdField)
    if (suppliedId !== undefined && suppliedId.trim() !== recordId) {
      throw new Error(`Record id does not match field: ${table.recordIdField}`)
    }
  }

  const [duplicate] = findDuplicateElementIds(sheet)
  if (duplicate !== undefined) throw new Error(`Duplicate element id: ${duplicate}`)

  const byId = new Map(sheet.elements.map((element) => [element.id, element]))
  // 表示位置は見た目の情報に限り、新しいRecordはTableの下に配置する。
  let lastRow = -1
  const includeRow = (id: string | undefined) => {
    if (id === undefined) return
    const element = byId.get(id)
    if (element !== undefined) lastRow = Math.max(lastRow, element.placement.row)
  }
  for (const field of table.fields) includeRow(field.headerElementId)
  for (const record of table.records) {
    for (const id of Object.values(record.cells)) includeRow(id)
  }
  let row = lastRow + 1
  const columnOf = (field: TableField, index: number): number => {
    const ids = [field.headerElementId, ...table.records.map((record) => fieldValue(record.cells, field.id))]
    for (const id of ids) {
      const element = id === undefined ? undefined : byId.get(id)
      if (element !== undefined) return element.placement.column
    }
    return index
  }
  const columns = table.fields.map(columnOf)
  while (
    sheet.elements.some(
      (element) =>
        element.placement.row === row && columns.includes(element.placement.column),
    )
  ) {
    row += 1
  }

  const cells: Record<string, string> = Object.create(null)
  const newElements: SpecElement[] = table.fields.map((field, index) => {
    const id = elementIdFor(tableId, recordId, field.id)
    if (byId.has(id)) throw new Error(`Duplicate element id: ${id}`)
    cells[field.id] = id
    const value = fieldValue(values, field.id) ?? (field.id === table.recordIdField ? recordId : '')
    return { value, attributes: {}, id, placement: { row, column: columns[index] } }
  })

  return replaceTable(
    { ...sheet, elements: [...sheet.elements, ...newElements] },
    { ...table, records: [...table.records, { id: recordId, cells }] },
  )
}

export interface DissolveTableOptions {
  /** Table解除後も意味を保てるよう、Field属性をElementへコピーする。 */
  materializeFieldAttributes?: boolean
}

/** Tableの重ね合わせを解除する。Elementはそのまま保持し、指定時のみ属性を補う。 */
export function dissolveTable(sheet: Sheet, tableId: string, options: DissolveTableOptions = {}): Sheet {
  const table = findTable(sheet, tableId)
  const elements = options.materializeFieldAttributes
    ? sheet.elements.map((element) =>
        element.id === undefined
          ? element
          : {
              ...element,
              attributes: { ...fieldAttributesFor(table, element.id), ...element.attributes },
            },
      )
    : sheet.elements
  return {
    ...sheet,
    elements,
    tables: (sheet.tables ?? []).filter((table) => table.id !== tableId),
  }
}
