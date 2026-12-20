import { describe, expect, it, vi } from 'vitest'
import { SpecEditorSession } from '../adapters/spec-editor-session'
import { newYtlDocument, prepareYtlDownload } from '../adapters/ytl-file'
import { makeCellKey } from '../core/cell-map'
import {
  handleGridClipboardKeyDown,
  selectionToBounds,
  type GridSelection,
  type SelectionBounds,
} from './spec-editor-clipboard'
import { boundsContain, commitRangeMove, getRangeMovePreview, rangeFromDrag, type GridCell } from './spec-editor-range'

function createSession(cells: Map<string, string>) {
  const session = new SpecEditorSession({
    environment: 'browser',
    readText: async () => '',
    writeText: async () => {},
  })
  session.setCellData(cells)
  return session
}

const source: SelectionBounds = { row0: 0, col0: 0, row1: 1, col1: 1 }
const destination: SelectionBounds = { row0: 1, col0: 1, row1: 2, col1: 2 }

describe('Acceptance (#71): ドラッグによるセル範囲の選択と移動', () => {
  it.each<{
    start: GridCell
    end: GridCell
    bounds: SelectionBounds
    text: string
  }>([
    { start: { row: 2, col: 2 }, end: { row: 0, col: 0 }, bounds: { row0: 0, col0: 0, row1: 2, col1: 2 }, text: 'A1\tB1\tC1\nA2\tB2\tC2\nA3\tB3\tC3' },
    { start: { row: 0, col: 0 }, end: { row: 2, col: 2 }, bounds: { row0: 0, col0: 0, row1: 2, col1: 2 }, text: 'A1\tB1\tC1\nA2\tB2\tC2\nA3\tB3\tC3' },
    { start: { row: 0, col: 2 }, end: { row: 2, col: 0 }, bounds: { row0: 0, col0: 0, row1: 2, col1: 2 }, text: 'A1\tB1\tC1\nA2\tB2\tC2\nA3\tB3\tC3' },
    { start: { row: 2, col: 0 }, end: { row: 0, col: 2 }, bounds: { row0: 0, col0: 0, row1: 2, col1: 2 }, text: 'A1\tB1\tC1\nA2\tB2\tC2\nA3\tB3\tC3' },
    { start: { row: 1, col: 2 }, end: { row: 1, col: 0 }, bounds: { row0: 1, col0: 0, row1: 1, col1: 2 }, text: 'A2\tB2\tC2' },
    { start: { row: 1, col: 0 }, end: { row: 1, col: 2 }, bounds: { row0: 1, col0: 0, row1: 1, col1: 2 }, text: 'A2\tB2\tC2' },
    { start: { row: 2, col: 1 }, end: { row: 0, col: 1 }, bounds: { row0: 0, col0: 1, row1: 2, col1: 1 }, text: 'B1\nB2\nB3' },
    { start: { row: 0, col: 1 }, end: { row: 2, col: 1 }, bounds: { row0: 0, col0: 1, row1: 2, col1: 1 }, text: 'B1\nB2\nB3' },
  ])('Scenario: $start から $end へ選択してコピー・切り取りする', async ({ start, end, bounds, text }) => {
    // Given 4 x 4 の表に異なる値が入っている
    const cells = new Map<string, string>()
    for (let row = 0; row < 4; row += 1) {
      for (let col = 0; col < 4; col += 1) {
        cells.set(makeCellKey(row, col), `${'ABCD'[col]}${row + 1}`)
      }
    }
    const session = createSession(cells)
    const writeText = vi.fn(async () => {})

    // When 始点から終点までドラッグしてショートカットを押す
    const selection = rangeFromDrag(start, end)
    expect(selection).not.toBeNull()
    if (selection === null) throw new Error('範囲選択が作成されなかった')
    const press = (key: string) => handleGridClipboardKeyDown(
      {
        key, selection, mode: 'ACTIVE', ctrlOrMeta: true,
        rowIdx: start.row, colFromArgs: start.col, displayRowCount: 4, displayColCount: 4,
        preventGridDefault: () => {},
      },
      {
        getCellData: session.getLatestCellData, getDocumentId: session.getDocumentId,
        applyCellDataUpdate: session.updateCellData, clipboard: { writeText },
      },
    )

    // Then 選択とコピーでは値を変更せず、切り取りでは同じ範囲だけを空にする
    const actualBounds = selectionToBounds(selection, 4, 4)
    expect(actualBounds).toEqual(bounds)
    const highlighted = new Set()
    for (let row = 0; row < 4; row += 1) {
      for (let col = 0; col < 4; col += 1) {
        if (boundsContain(actualBounds, row, col)) highlighted.add(makeCellKey(row, col))
      }
    }
    await press('c')
    expect(session.getLatestCellData()).toEqual(cells)
    await press('x')
    expect(writeText.mock.calls).toEqual([[text], [text]])
    const expectedHighlight = new Set()
    const remaining = new Map(cells)
    for (let row = bounds.row0; row <= bounds.row1; row += 1) {
      for (let col = bounds.col0; col <= bounds.col1; col += 1) {
        const key = makeCellKey(row, col)
        expectedHighlight.add(key)
        remaining.delete(key)
      }
    }
    expect(highlighted).toEqual(expectedHighlight)
    expect(session.getLatestCellData()).toEqual(remaining)
  })

  it('Scenario: 同じセルで押して離すと単一セルのままになる', () => {
    const cell = { row: 1, col: 1 }
    expect(rangeFromDrag(cell, cell)).toBeNull()
  })

  it('Scenario: 重なる場所へ空セル・前後の空白・セル内改行を含む範囲を移動する', () => {
    // Given A1:B2 内に異なる値と空セル、D4 に範囲外の値がある
    const cells = new Map([
      [makeCellKey(0, 0), '  前後  '],
      [makeCellKey(1, 0), '行1\n行2'],
      [makeCellKey(1, 1), '末尾'],
      [makeCellKey(3, 3), '範囲外'],
    ])
    const session = createSession(cells)
    const confirmOverwrite = vi.fn(() => false)

    // When 枠の右下をつかみ、移動先の左上が B2 になるようにドラッグする
    const target = getRangeMovePreview(source, { row: 1, col: 1 }, { row: 2, col: 2 }, 4, 4)
    expect(target).toEqual(destination)
    expect(session.getLatestCellData()).toEqual(cells)
    expect(commitRangeMove(source, target, {
      getCellData: session.getLatestCellData,
      applyCellDataUpdate: session.updateCellData,
      confirmOverwrite,
    })).toBe(true)

    // Then 元の値が行列順に移動し、Undo と Redo がそれぞれ一度で完了する
    expect(confirmOverwrite).not.toHaveBeenCalled()
    const moved = new Map([
      [makeCellKey(1, 1), '  前後  '],
      [makeCellKey(2, 1), '行1\n行2'],
      [makeCellKey(2, 2), '末尾'],
      [makeCellKey(3, 3), '範囲外'],
    ])
    expect(session.getLatestCellData()).toEqual(moved)
    session.undo()
    expect(session.getLatestCellData()).toEqual(cells)
    session.redo()
    expect(session.getLatestCellData()).toEqual(moved)
  })

  it.each([{ row: 1, col: 2 }, { row: 2, col: 1 }, { row: 2, col: 2 }])(
    'Scenario: ($row, $col) の意図しない上書きを防ぎ、承認された場合だけ移動する',
    ({ row, col }) => {
      // Given 移動元の空セルに対応する移動先に、空白だけの既存値がある
      const cells = new Map([[makeCellKey(0, 0), 'a'], [makeCellKey(row, col), '  ']])
      const session = createSession(cells)
      const confirmOverwrite = vi.fn(() => false)
      const context = {
        getCellData: session.getLatestCellData,
        applyCellDataUpdate: vi.fn(session.updateCellData),
        confirmOverwrite,
      }

      // When ドロップ時に上書きを取り消す
      expect(commitRangeMove(source, destination, context)).toBe(false)

      // Then 確認が行われ、値と履歴を変更しない
      expect(confirmOverwrite).toHaveBeenCalledOnce()
      expect(context.applyCellDataUpdate).not.toHaveBeenCalled()
      expect(session.getLatestCellData()).toEqual(cells)

      confirmOverwrite.mockReturnValue(true)
      expect(commitRangeMove(source, destination, context)).toBe(true)
      expect(context.applyCellDataUpdate).toHaveBeenCalledOnce()
      expect(session.getLatestCellData()).toEqual(new Map([[makeCellKey(1, 1), 'a']]))
    },
  )

  it.each([
    { grab: { row: 0, col: 0 }, hover: null },
    { grab: { row: 0, col: 0 }, hover: { row: 0, col: 0 } },
    { grab: { row: 1, col: 1 }, hover: { row: 0, col: 1 } },
    { grab: { row: 1, col: 1 }, hover: { row: 1, col: 0 } },
    { grab: { row: 0, col: 0 }, hover: { row: 3, col: 0 } },
    { grab: { row: 0, col: 0 }, hover: { row: 0, col: 3 } },
  ])(
    'Scenario: 表外、不完全な移動先、または同じ場所へドロップしても表を維持する ($grab → $hover)',
    ({ grab, hover }) => {
      // Given A1:B2 の枠をつかむ
      const cells = new Map([[makeCellKey(0, 0), 'a']])
      const session = createSession(cells)
      const applyCellDataUpdate = vi.fn(session.updateCellData)
      const confirmOverwrite = vi.fn(() => true)

      // When 移動できない位置でドロップする
      const target = getRangeMovePreview(source, grab, hover, 4, 4)
      expect(target).toBeNull()
      expect(commitRangeMove(source, target, {
        getCellData: session.getLatestCellData, applyCellDataUpdate, confirmOverwrite,
      })).toBe(false)

      // Then 表も編集履歴も変わらない
      expect(session.getLatestCellData()).toEqual(cells)
      expect(applyCellDataUpdate).not.toHaveBeenCalled()
      expect(confirmOverwrite).not.toHaveBeenCalled()
    },
  )

  it.each([
    { edge: '上端', row: 0, col: 1 },
    { edge: '左端', row: 1, col: 0 },
    { edge: '下端', row: 2, col: 1 },
    { edge: '右端', row: 1, col: 2 },
  ])('Scenario: 表の$edgeへ一方向に移動する', ({ row, col }) => {
    // Given B2:C3 に異なる4つの値がある
    const offsetSource = { row0: 1, col0: 1, row1: 2, col1: 2 }
    const cells = new Map([
      [makeCellKey(1, 1), '上左'],
      [makeCellKey(1, 2), '上右'],
      [makeCellKey(2, 1), '下左'],
      [makeCellKey(2, 2), '下右'],
      [makeCellKey(0, 0), '範囲外'],
    ])
    const session = createSession(cells)
    const confirmOverwrite = vi.fn(() => false)

    // When B2 側の枠をつかみ、縦か横だけにずらして表の端へドロップする
    const target = getRangeMovePreview(offsetSource, { row: 1, col: 1 }, { row, col }, 4, 4)
    expect(target).toEqual({ row0: row, col0: col, row1: row + 1, col1: col + 1 })
    expect(commitRangeMove(offsetSource, target, {
      getCellData: session.getLatestCellData,
      applyCellDataUpdate: session.updateCellData,
      confirmOverwrite,
    })).toBe(true)

    // Then 重なっていた値も含めて移動し、確認なしで正しい行列順を維持する
    expect(confirmOverwrite).not.toHaveBeenCalled()
    expect(session.getLatestCellData()).toEqual(new Map([
      [makeCellKey(row, col), '上左'],
      [makeCellKey(row, col + 1), '上右'],
      [makeCellKey(row + 1, col), '下左'],
      [makeCellKey(row + 1, col + 1), '下右'],
      [makeCellKey(0, 0), '範囲外'],
    ]))
  })

  it('Scenario: ドロップ確認中に編集された値を保持する', () => {
    // Given 上書き確認が必要な移動先に既存値がある
    const key = makeCellKey(2, 2)
    const cells = new Map([[makeCellKey(0, 0), '移動元'], [key, '既存']])
    const session = createSession(cells)
    const edited = new Map(cells).set(key, '確認中の変更')

    // When 確認を返す前に同じ表が更新される
    commitRangeMove(source, destination, {
      getCellData: session.getLatestCellData,
      applyCellDataUpdate: session.updateCellData,
      confirmOverwrite: () => {
        session.setCellData(edited)
        return true
      },
    })

    // Then 確認時の古い値による移動は反映されず、更新だけが Undo で戻る
    expect(session.getLatestCellData()).toEqual(edited)
    session.undo()
    expect(session.getLatestCellData()).toEqual(cells)
  })
})

function exportYtlText(cellData: Map<string, string>): string {
  const { bytes } = prepareYtlDownload({ ...newYtlDocument(), cellData })
  return new TextDecoder().decode(bytes)
}

describe('Acceptance (#76): 範囲を再選択中に Ctrl+X を押しても強調範囲外のセルを消さない', () => {
  const createNineCells = () => {
    const cells = new Map<string, string>()
    for (let row = 0; row < 3; row += 1) {
      for (let col = 0; col < 3; col += 1) {
        cells.set(makeCellKey(row, col), `${'ABC'[col]}${row + 1}`)
      }
    }
    return cells
  }

  it('Scenario: 範囲を再選択中に Ctrl+X を押しても強調範囲外のセルを消さない', async () => {
    // Given A1:C3 の9セルに異なる値を入れ、その9セルを選択済みである
    const cells = createNineCells()
    const session = createSession(cells)
    const previousSelection: GridSelection = { kind: 'range', row0: 0, col0: 0, row1: 2, col1: 2 }
    const writeText = vi.fn(async () => {})

    // When A1 の中央から B2 へ再ドラッグし、4セルの強調表示中にボタンを離さず Ctrl+X を押す
    const dragSelection = rangeFromDrag({ row: 0, col: 0 }, { row: 1, col: 1 })
    expect(dragSelection).not.toBeNull()
    await handleGridClipboardKeyDown(
      {
        key: 'x',
        selection: previousSelection,
        dragSelection,
        mode: 'ACTIVE',
        ctrlOrMeta: true,
        rowIdx: 0,
        colFromArgs: 0,
        displayRowCount: 3,
        displayColCount: 3,
        preventGridDefault: () => {},
      },
      {
        getCellData: session.getLatestCellData,
        getDocumentId: session.getDocumentId,
        applyCellDataUpdate: session.updateCellData,
        clipboard: { writeText },
      },
    )

    // Then C1、C2、A3、B3、C3 は変化せず、切り取りが実行される場合も A1:B2 だけが対象になる
    const expectedRemaining = new Map([
      [makeCellKey(0, 2), 'C1'],
      [makeCellKey(1, 2), 'C2'],
      [makeCellKey(2, 0), 'A3'],
      [makeCellKey(2, 1), 'B3'],
      [makeCellKey(2, 2), 'C3'],
    ])
    expect(writeText.mock.calls).toEqual([['A1\tB1\nA2\tB2']])
    expect(session.getLatestCellData()).toEqual(expectedRemaining)
    const ytlDuringDrag = exportYtlText(session.getLatestCellData())
    for (const value of ['C1', 'C2', 'A3', 'B3', 'C3']) {
      expect(ytlDuringDrag).toContain(value)
    }
    for (const value of ['A1', 'B1', 'A2', 'B2']) {
      expect(ytlDuringDrag).not.toContain(`|${value}|`)
    }

    // 解放後に確定した A1:B2 に対しても同じ範囲が参照される
    await handleGridClipboardKeyDown(
      {
        key: 'c',
        selection: dragSelection,
        dragSelection: null,
        mode: 'ACTIVE',
        ctrlOrMeta: true,
        rowIdx: 0,
        colFromArgs: 0,
        displayRowCount: 3,
        displayColCount: 3,
        preventGridDefault: () => {},
      },
      {
        getCellData: session.getLatestCellData,
        getDocumentId: session.getDocumentId,
        applyCellDataUpdate: session.updateCellData,
        clipboard: { writeText },
      },
    )
    expect(writeText.mock.calls).toEqual([['A1\tB1\nA2\tB2'], ['\t\n\t']])
    expect(exportYtlText(session.getLatestCellData())).toBe(ytlDuringDrag)
  })

  it.each<{ label: string; selection: GridSelection; start: GridCell; end: GridCell }>([
    {
      label: '9セル範囲から逆方向再ドラッグ (B2 -> A1)',
      selection: { kind: 'range', row0: 0, col0: 0, row1: 2, col1: 2 },
      start: { row: 1, col: 1 },
      end: { row: 0, col: 0 },
    },
    {
      label: '単一セル選択からドラッグ (A1 -> B2)',
      selection: { kind: 'cell', row: 0, col: 0 },
      start: { row: 0, col: 0 },
      end: { row: 1, col: 1 },
    },
    {
      label: '行選択からドラッグ (A1 -> B2)',
      selection: { kind: 'row', row: 0 },
      start: { row: 0, col: 0 },
      end: { row: 1, col: 1 },
    },
  ])('押下中の Ctrl+C と解放後の Ctrl+X で TSV と残存セルが一致する ($label)', async ({ selection, start, end }) => {
    const cells = createNineCells()
    const session = createSession(cells)
    const writeText = vi.fn(async () => {})
    const dragSelection = rangeFromDrag(start, end)
    expect(dragSelection).not.toBeNull()

    const ctx = {
      getCellData: session.getLatestCellData,
      getDocumentId: session.getDocumentId,
      applyCellDataUpdate: session.updateCellData,
      clipboard: { writeText },
    }

    // 押下中の Ctrl+C
    await handleGridClipboardKeyDown(
      {
        key: 'c',
        selection,
        dragSelection,
        mode: 'ACTIVE',
        ctrlOrMeta: true,
        rowIdx: start.row,
        colFromArgs: start.col,
        displayRowCount: 3,
        displayColCount: 3,
        preventGridDefault: () => {},
      },
      ctx,
    )
    expect(writeText.mock.calls).toEqual([['A1\tB1\nA2\tB2']])
    expect(session.getLatestCellData()).toEqual(cells)

    // 解放後の Ctrl+X
    await handleGridClipboardKeyDown(
      {
        key: 'x',
        selection: dragSelection,
        dragSelection: null,
        mode: 'ACTIVE',
        ctrlOrMeta: true,
        rowIdx: start.row,
        colFromArgs: start.col,
        displayRowCount: 3,
        displayColCount: 3,
        preventGridDefault: () => {},
      },
      ctx,
    )
    expect(writeText.mock.calls).toEqual([['A1\tB1\nA2\tB2'], ['A1\tB1\nA2\tB2']])
    expect(session.getLatestCellData()).toEqual(new Map([
      [makeCellKey(0, 2), 'C1'],
      [makeCellKey(1, 2), 'C2'],
      [makeCellKey(2, 0), 'A3'],
      [makeCellKey(2, 1), 'B3'],
      [makeCellKey(2, 2), 'C3'],
    ]))
  })
})
