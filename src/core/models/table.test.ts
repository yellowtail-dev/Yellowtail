import { describe, expect, it } from 'vitest'
import { validateSheetAttributes, type AttributeDictionary } from './attribute-dictionary'
import { createSheet, moveElement, type Sheet, type SpecElement } from './sheet'
import {
  addTableRecord,
  applyFieldAttributes,
  createTableFromRange,
  dissolveTable,
  getEffectiveAttributes,
  readTableRecords,
} from './table'

const qaDictionary: AttributeDictionary = {
  id: 'qa',
  attributes: [
    { key: 'role' },
    { key: 'required' },
    { key: 'allowed' },
  ],
}

/** Table化前の、自由編集状態にあるテスト仕様書のサンプル。 */
function freeEditedTestSpec(): Sheet {
  const rows = [
    ['test-id', 'procedure', 'expected', 'test-result', 'evidence'],
    ['TC-001', '正しい認証情報でログインする', 'ダッシュボードが表示される', '合格', '画像/tc-001.png'],
    ['TC-002', '誤ったパスワードでログインする', 'エラーメッセージが表示される', '不合格', ''],
  ]
  const elements: SpecElement[] = [
    { value: 'ログイン機能テスト仕様書', attributes: {}, placement: { row: 0, column: 0 } },
  ]
  rows.forEach((cells, r) =>
    cells.forEach((value, c) => elements.push({ value, attributes: {}, placement: { row: r + 2, column: c + 1 } })),
  )
  return { ...createSheet(elements), attributeImports: [{ dictionary: 'qa', attributes: '*' }] }
}

const range = { top: 2, left: 1, bottom: 4, right: 5 }

describe('addTableRecord', () => {
  it('1列135,000件の既存値を保持して末尾に追加する', () => {
    const count = 135_000
    const elements = Array.from({ length: count }, (_, row) => ({
      id: `cell-${row}`,
      value: String(row),
      attributes: {},
      placement: { row, column: 2 },
    }))
    const records = elements.map(({ id, value }) => ({ id: value, cells: { name: id } }))
    const sheet: Sheet = {
      elements,
      tables: [{ id: 't', fields: [{ id: 'name', attributes: {} }], records }],
    }

    const result = addTableRecord(sheet, 't', 'next', { name: '追加' })
    const updated = result.tables?.[0].records
    expect(updated).toHaveLength(count + 1)
    expect(result.elements).toHaveLength(count + 1)
    expect(result.elements.slice(0, count).every((cell, row) => cell.value === String(row))).toBe(true)
    expect(updated?.at(-1)?.id).toBe('next')
    expect(result.elements.at(-1)).toMatchObject({
      id: updated?.at(-1)?.cells.name,
      value: '追加',
      placement: { row: count, column: 2 },
    })
  })

  it('途中の空き行を埋めず、最下行の次に追加する', () => {
    const sheet: Sheet = {
      elements: [
        { id: 'a', value: 'A', attributes: {}, placement: { row: 8, column: 1 } },
        { id: 'b', value: 'B', attributes: {}, placement: { row: 2, column: 1 } },
      ],
      tables: [{
        id: 't',
        fields: [{ id: 'name', attributes: {} }],
        records: [{ id: '1', cells: { name: 'a' } }, { id: '2', cells: { name: 'b' } }],
      }],
    }
    expect(addTableRecord(sheet, 't', '3').elements.at(-1)?.placement).toEqual({ row: 9, column: 1 })
  })
})

describe('テスト仕様書Sheetに対するTableの重ね合わせ', () => {
  it('自由編集からTable化、属性設定、Record追加、Table解除までを確認する', () => {
    const original = freeEditedTestSpec()

    // 範囲をTable化する
    let sheet = createTableFromRange(original, { tableId: 'login-tests', range, recordIdField: 'test-id' })
    expect(sheet.tables?.[0].fields.map((field) => field.id)).toEqual([
      'test-id',
      'procedure',
      'expected',
      'test-result',
      'evidence',
    ])
    expect(readTableRecords(sheet, 'login-tests').map((record) => record.id)).toEqual(['TC-001', 'TC-002'])
    // TC-002の証跡セルは空なのでElementを作らず、Recordにも参照を登録しない。
    expect(sheet.tables?.[0].records[1].cells.evidence).toBeUndefined()

    // Field属性をElement自体を書き換えずに適用する
    sheet = applyFieldAttributes(sheet, 'login-tests', 'test-result', { role: 'テスト結果', allowed: '合格|不合格' })
    sheet = applyFieldAttributes(sheet, 'login-tests', 'evidence', { role: '証跡' })
    expect(getEffectiveAttributes(sheet, 'login-tests/TC-001/test-result')).toEqual({
      role: 'テスト結果',
      allowed: '合格|不合格',
    })
    expect(sheet.elements.find((e) => e.id === 'login-tests/TC-001/test-result')?.attributes).toEqual({})

    // Recordを追加する。値を指定しないFieldもEmpty Elementとして作成する
    sheet = addTableRecord(sheet, 'login-tests', 'TC-003', {
      procedure: 'パスワードを再設定する',
      expected: '再設定メールが送信される',
    })
    expect(readTableRecords(sheet, 'login-tests')[2]).toEqual({
      id: 'TC-003',
      values: {
        'test-id': 'TC-003',
        procedure: 'パスワードを再設定する',
        expected: '再設定メールが送信される',
        'test-result': '',
        evidence: '',
      },
    })
    const emptyResult = sheet.elements.find((e) => e.id === 'login-tests/TC-003/test-result')
    expect(emptyResult).toMatchObject({ value: '', placement: { row: 5, column: 4 } })
    expect(getEffectiveAttributes(sheet, 'login-tests/TC-003/test-result').role).toBe('テスト結果')
    expect(validateSheetAttributes(sheet, [qaDictionary])).toEqual([])

    // Tableを解除しても、既存Elementの値・属性・表示位置が保たれる
    const dissolved = dissolveTable(sheet, 'login-tests')
    expect(dissolved.tables).toEqual([])
    for (const before of original.elements) {
      const after = dissolved.elements.find((e) => samePlace(e, before))
      expect(after).toMatchObject({ value: before.value, attributes: before.attributes, placement: before.placement })
    }
    expect(dissolved.elements).toHaveLength(original.elements.length + 5)

    // 意味を残す形でTableを解除すると、Empty ElementにもField属性を引き継ぐ
    const kept = dissolveTable(sheet, 'login-tests', { materializeFieldAttributes: true })
    expect(kept.elements.find((e) => e.id === 'login-tests/TC-003/test-result')).toMatchObject({
      value: '',
      attributes: { role: 'テスト結果', allowed: '合格|不合格' },
    })
  })

  it('座標を意味の正本として扱わない', () => {
    let sheet = createTableFromRange(freeEditedTestSpec(), { tableId: 't', range, recordIdField: 'test-id' })
    sheet = applyFieldAttributes(sheet, 't', 'expected', { required: 'true' })
    const before = readTableRecords(sheet, 't')

    // データ行を入れ替え、すべての列の表示位置をずらす。
    const moved: Sheet = {
      ...sheet,
      elements: sheet.elements.map((element) => {
        const { row, column } = element.placement
        const swapped = row === 3 ? 4 : row === 4 ? 3 : row
        return moveElement(element, { row: swapped + 10, column: column + 7 })
      }),
    }

    expect(readTableRecords(moved, 't')).toEqual(before)
    expect(getEffectiveAttributes(moved, 't/TC-002/expected')).toEqual({ required: 'true' })
  })

  it('曖昧なTableを拒否する', () => {
    const sheet = freeEditedTestSpec()
    const withDuplicate: Sheet = {
      ...sheet,
      elements: sheet.elements.map((e) => (e.value === 'TC-002' ? { ...e, value: 'TC-001' } : e)),
    }

    expect(() => createTableFromRange(withDuplicate, { tableId: 't', range, recordIdField: 'test-id' })).toThrow(
      'Duplicate record id: TC-001',
    )
    const table = createTableFromRange(sheet, { tableId: 't', range, recordIdField: 'test-id' })
    expect(() => addTableRecord(table, 't', 'TC-001')).toThrow('Duplicate record id: TC-001')
    expect(() => addTableRecord(table, 't', 'TC-003', { 'test-id': 'TC-004' })).toThrow(
      'Record id does not match field: test-id',
    )
    expect(() => applyFieldAttributes(table, 't', 'unknown', {})).toThrow('Unknown field: t.unknown')
  })

  it('ユーザー定義Element IDを維持し、Element属性をFieldの既定値より優先する', () => {
    const sheet = freeEditedTestSpec()
    sheet.elements = sheet.elements.map((element) =>
      element.value === '合格'
        ? { ...element, id: 'my-result', attributes: { role: '独自設定', required: 'true' } }
        : element,
    )
    const table = applyFieldAttributes(
      createTableFromRange(sheet, { tableId: 't', range, recordIdField: 'test-id' }),
      't',
      'test-result',
      { role: 'テスト結果' },
    )

    expect(table.tables?.[0].records[0].cells['test-result']).toBe('my-result')
    expect(getEffectiveAttributes(table, 'my-result')).toEqual({ role: '独自設定', required: 'true' })
    expect(validateSheetAttributes(table, [qaDictionary])).toEqual([])
    expect(dissolveTable(table, 't').elements.find((element) => element.id === 'my-result')).toEqual(
      sheet.elements.find((element) => element.id === 'my-result'),
    )
  })

  it('Table下の自由記述セルを上書きせずにRecordを追加する', () => {
    const sheet = freeEditedTestSpec()
    sheet.elements.push({ value: '自由記述', attributes: {}, placement: { row: 5, column: 2 } })
    const table = addTableRecord(
      createTableFromRange(sheet, { tableId: 't', range, recordIdField: 'test-id' }),
      't',
      'TC-003',
    )

    expect(table.elements.find((element) => element.id === 't/TC-003/procedure')?.placement).toEqual({
      row: 6,
      column: 2,
    })
    expect(table.elements.find((element) => element.value === '自由記述')?.placement).toEqual({
      row: 5,
      column: 2,
    })
  })

  it('複数のTableがあるSheetで指定したTableのField属性だけを更新する', () => {
    const secondRows = [
      ['test-id', 'test-result'],
      ['TC-101', '未実施'],
    ]
    const sheet = freeEditedTestSpec()
    secondRows.forEach((cells, r) =>
      cells.forEach((value, c) =>
        sheet.elements.push({ value, attributes: {}, placement: { row: r + 8, column: c + 1 } }),
      ),
    )
    const secondRange = { top: 8, left: 1, bottom: 9, right: 2 }

    let withTables = createTableFromRange(sheet, {
      tableId: 'login-tests',
      range,
      recordIdField: 'test-id',
    })
    withTables = createTableFromRange(withTables, {
      tableId: 'logout-tests',
      range: secondRange,
      recordIdField: 'test-id',
    })

    withTables = applyFieldAttributes(withTables, 'login-tests', 'test-result', {
      role: 'ログイン結果',
    })
    withTables = applyFieldAttributes(withTables, 'logout-tests', 'test-result', {
      role: 'ログアウト結果',
    })

    expect(getEffectiveAttributes(withTables, 'logout-tests/TC-101/test-result')).toEqual({
      role: 'ログアウト結果',
    })
    expect(getEffectiveAttributes(withTables, 'login-tests/TC-001/test-result')).toEqual({
      role: 'ログイン結果',
    })
    expect(getEffectiveAttributes(withTables, 'logout-tests/TC-101/test-id')).toEqual({})
  })

  it('既存Tableや既存ElementとのID衝突を拒否する', () => {
    const secondRange = { top: 8, left: 1, bottom: 9, right: 2 }
    const sheetWithSecondRange = freeEditedTestSpec()
    sheetWithSecondRange.elements.push(
      { value: 'test-id', attributes: {}, placement: { row: 8, column: 1 } },
      { value: 'test-result', attributes: {}, placement: { row: 8, column: 2 } },
      { value: 'TC-101', attributes: {}, placement: { row: 9, column: 1 } },
      { value: '未実施', attributes: {}, placement: { row: 9, column: 2 } },
    )

    let withTables = createTableFromRange(sheetWithSecondRange, {
      tableId: 'login-tests',
      range,
      recordIdField: 'test-id',
    })
    withTables = createTableFromRange(withTables, {
      tableId: 'logout-tests',
      range: secondRange,
      recordIdField: 'test-id',
    })

    expect(() =>
      createTableFromRange(withTables, {
        tableId: 'login-tests',
        range: secondRange,
        recordIdField: 'test-id',
      }),
    ).toThrow('Duplicate table id: login-tests')

    const withCollidingCellId = freeEditedTestSpec()
    withCollidingCellId.elements[0] = {
      ...withCollidingCellId.elements[0],
      id: 't/TC-001/procedure',
    }
    expect(() =>
      createTableFromRange(withCollidingCellId, { tableId: 't', range, recordIdField: 'test-id' }),
    ).toThrow('Duplicate element id: t/TC-001/procedure')

    const withCollidingHeaderId = freeEditedTestSpec()
    withCollidingHeaderId.elements[0] = {
      ...withCollidingHeaderId.elements[0],
      id: 't/fields/procedure',
    }
    expect(() =>
      createTableFromRange(withCollidingHeaderId, { tableId: 't', range, recordIdField: 'test-id' }),
    ).toThrow('Duplicate element id: t/fields/procedure')
  })
})

function samePlace(a: SpecElement, b: SpecElement): boolean {
  return a.placement.row === b.placement.row && a.placement.column === b.placement.column
}
