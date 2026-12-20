import { describe, expect, it, vi } from 'vitest'
import { SpecEditorSession } from '../adapters/spec-editor-session'
import { newYtlDocument, prepareYtlDownload } from '../adapters/ytl-file'
import { makeCellKey } from '../core/cell-map'
import {
  applyHistoryEntry,
  diffCellMaps,
  patchIsEmpty,
  type EditorHistoryEntry,
} from '../core/editor-history'
import {
  handleGridClipboardKeyDown,
  performPaste,
  resolvePasteAnchor,
  type ClipboardActionContext,
  type ClipboardPort,
  type GridSelection,
} from './spec-editor-clipboard'

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createEditorHarness(initialCells: Array<[number, number, string]>, documentId = 'doc-1') {
  let cellData = new Map<string, string>()
  for (const [r, c, v] of initialCells) {
    if (v !== '') {
      cellData.set(makeCellKey(r, c), v)
    }
  }
  let currentDocId: string | number = documentId
  let past: EditorHistoryEntry[] = []
  let future: EditorHistoryEntry[] = []
  let displayRows = 5
  let displayCols = 4
  const messages: string[] = []
  const ensureDisplayCalls: Array<{ minRows: number; minCols: number }> = []

  const applyCellDataUpdate = (
    updater: (current: Map<string, string>) => Map<string, string>,
    options?: { minRows?: number; minCols?: number },
  ) => {
    if (options && (options.minRows !== undefined || options.minCols !== undefined)) {
      const minRows = options.minRows ?? displayRows
      const minCols = options.minCols ?? displayCols
      ensureDisplayCalls.push({ minRows, minCols })
      displayRows = Math.max(displayRows, minRows)
      displayCols = Math.max(displayCols, minCols)
    }
    const next = updater(cellData)
    if (next === cellData) {
      return
    }
    const { undo, redo } = diffCellMaps(cellData, next)
    if (patchIsEmpty(undo)) {
      return
    }
    past = [...past, { cells: { undo, redo } }]
    future = []
    cellData = next
  }

  const editCell = (row: number, col: number, value: string) => {
    applyCellDataUpdate((current) => {
      const next = new Map(current)
      const key = makeCellKey(row, col)
      if (value === '') {
        next.delete(key)
      } else {
        next.set(key, value)
      }
      return next
    })
  }

  const switchDocument = (
    nextDocId: string | number,
    nextCells: Array<[number, number, string]>,
  ) => {
    currentDocId = nextDocId
    cellData = new Map()
    for (const [r, c, v] of nextCells) {
      if (v !== '') {
        cellData.set(makeCellKey(r, c), v)
      }
    }
    past = []
    future = []
  }

  const undo = () => {
    if (past.length === 0) return
    const entry = past[past.length - 1]!
    past = past.slice(0, -1)
    const applied = applyHistoryEntry(entry, 'undo', {
      cellData,
      colWidths: new Map(),
      rowHeights: new Map(),
      gridRowCount: displayRows,
      gridColCount: displayCols,
      columnHeaders: ['a', 'b', 'c', 'd'],
    })
    cellData = applied.cellData
    future = [...future, entry]
  }

  const createContext = (
    clipboard?: ClipboardPort | null,
    getEditingCell?: () => { row: number; col: number } | null,
  ): ClipboardActionContext => ({
    getCellData: () => cellData,
    getDocumentId: () => currentDocId,
    getEditingCell,
    applyCellDataUpdate,
    ensureDisplaySize: (minRows, minCols) => {
      ensureDisplayCalls.push({ minRows, minCols })
      displayRows = Math.max(displayRows, minRows)
      displayCols = Math.max(displayCols, minCols)
    },
    onMessage: (message) => {
      messages.push(message)
    },
    clipboard,
  })

  return {
    getCell: (row: number, col: number) => cellData.get(makeCellKey(row, col)) ?? '',
    getHistoryLength: () => past.length,
    getRedoLength: () => future.length,
    getLastMessage: () => messages[messages.length - 1] ?? '',
    getEnsureDisplayCalls: () => ensureDisplayCalls,
    getDisplaySize: () => ({ displayRows, displayCols }),
    editCell,
    switchDocument,
    undo,
    createContext,
  }
}

describe('Acceptance: 貼り付け後の表を復元できる範囲に保つ', () => {
  it('右下から復元可能な範囲を超える貼り付けを、セルや履歴を変更せずに拒否する', async () => {
    const session = new SpecEditorSession({
      environment: 'browser',
      readText: async () => '',
      writeText: async () => {},
    })
    const cells = new Map([[makeCellKey(1999, 999), '既存値']])
    session.replaceWithYtl(cells)
    const ctx: ClipboardActionContext = {
      getCellData: () => session.getSnapshot().cellData,
      getDocumentId: session.getDocumentId,
      applyCellDataUpdate: session.updateCellData,
      ensureDisplaySize: session.ensureDisplaySize,
      onMessage: session.setClipboardMessage,
      clipboard: { readText: async () => '1行目\n2行目' },
    }

    const { promise } = pressShortcut('v', { kind: 'cell', row: 1999, col: 999 }, ctx)

    expect(await promise).toMatchObject({ ok: false, reason: expect.stringContaining('200万') })
    expect(session.getSnapshot()).toMatchObject({
      clipboardMessage: expect.stringContaining('200万'),
      gridRowCount: 2000,
      gridColCount: 1000,
      canUndo: false,
    })
    expect(session.getSnapshot().cellData).toBe(cells)
  })
})

function pressShortcut(
  key: 'c' | 'x' | 'v',
  selection: GridSelection,
  ctx: ClipboardActionContext,
  options?: { rowIdx?: number; colFromArgs?: number | null; displayRowCount?: number; displayColCount?: number },
) {
  let prevented = false
  const rowIdx =
    options?.rowIdx ??
    (selection.kind === 'cell'
      ? selection.row
      : selection.kind === 'row'
        ? selection.row
        : selection.kind === 'range'
          ? selection.row0
          : 0)
  const colFromArgs =
    options?.colFromArgs !== undefined
      ? options.colFromArgs
      : selection.kind === 'cell'
        ? selection.col
        : selection.kind === 'column'
          ? selection.col
          : selection.kind === 'row'
            ? null
            : selection.col0

  const promise = handleGridClipboardKeyDown(
    {
      key,
      mode: 'ACTIVE',
      ctrlOrMeta: true,
      rowIdx,
      colFromArgs,
      selection,
      displayRowCount: options?.displayRowCount ?? 3,
      displayColCount: options?.displayColCount ?? 3,
      preventGridDefault: () => {
        prevented = true
      },
    },
    ctx,
  )

  return { promise, getPrevented: () => prevented }
}

describe('Acceptance (#48): 切り取りでクリップボードへの書き込みに失敗したら元のセルを残す', () => {
  it('Scenario: 切り取りでクリップボードへの書き込みに失敗したら元のセルを残す', async () => {
    // Given A1 に `a` があり、クリップボードへの書き込みが拒否される
    const harness = createEditorHarness([[0, 0, 'a']])
    const clipboard: ClipboardPort = {
      writeText: () => Promise.reject(new Error('Permission denied')),
    }

    // When A1 で Ctrl+X を押す
    const { promise, getPrevented } = pressShortcut(
      'x',
      { kind: 'cell', row: 0, col: 0 },
      harness.createContext(clipboard),
    )
    const result = await promise

    // Then A1 は `a` のままで履歴は変わらず、失敗理由が表示される
    expect(getPrevented()).toBe(true)
    expect(result?.ok).toBe(false)
    expect(harness.getCell(0, 0)).toBe('a')
    expect(harness.getHistoryLength()).toBe(0)
    expect(harness.getLastMessage()).toContain('Permission denied')
  })

  it('拒否・API 未対応時はセル、行、列のどの選択でも値を維持し、失敗理由を表示する', async () => {
    const selections: Array<{ label: string; selection: GridSelection }> = [
      { label: 'cell', selection: { kind: 'cell', row: 0, col: 0 } },
      { label: 'row', selection: { kind: 'row', row: 0 } },
      { label: 'column', selection: { kind: 'column', col: 0 } },
    ]

    const failingClipboards: Array<{ label: string; clipboard: ClipboardPort | null | undefined }> = [
      {
        label: 'rejected',
        clipboard: { writeText: () => Promise.reject(new Error('NotAllowedError')) },
      },
      { label: 'missing clipboard object', clipboard: undefined },
      { label: 'missing writeText method', clipboard: {} },
    ]

    for (const { selection } of selections) {
      for (const { clipboard } of failingClipboards) {
        // Given
        const harness = createEditorHarness([
          [0, 0, 'a'],
          [0, 1, 'b'],
          [1, 0, 'a2'],
        ])

        // When
        const { promise } = pressShortcut('x', selection, harness.createContext(clipboard))
        const result = await promise

        // Then
        expect(result?.ok).toBe(false)
        expect(harness.getCell(0, 0)).toBe('a')
        expect(harness.getCell(0, 1)).toBe('b')
        expect(harness.getCell(1, 0)).toBe('a2')
        expect(harness.getHistoryLength()).toBe(0)
        expect(harness.getLastMessage().length).toBeGreaterThan(0)
      }
    }
  })

  it('通常の成功時だけセル・行・列の選択範囲を一度削除し、重複切り取りでも二重に削除しない', async () => {
    // Given: cell cut
    const cellHarness = createEditorHarness([
      [0, 0, 'a'],
      [0, 1, 'b'],
    ])
    const deferred1 = createDeferred<void>()
    const deferred2 = createDeferred<void>()
    let writeCalls = 0
    const written: string[] = []
    const clipboard: ClipboardPort = {
      writeText: (text) => {
        written.push(text)
        writeCalls += 1
        return writeCalls === 1 ? deferred1.promise : deferred2.promise
      },
    }

    // When: Ctrl+X twice before write completes
    const ctx = cellHarness.createContext(clipboard)
    const cut1 = pressShortcut('x', { kind: 'cell', row: 0, col: 0 }, ctx)
    const cut2 = pressShortcut('x', { kind: 'cell', row: 0, col: 0 }, ctx)

    // Before write completes, cell is still intact
    expect(cellHarness.getCell(0, 0)).toBe('a')
    expect(cellHarness.getHistoryLength()).toBe(0)

    deferred1.resolve()
    deferred2.resolve()
    await Promise.all([cut1.promise, cut2.promise])

    // Then: deleted once
    expect(written).toEqual(['a', 'a'])
    expect(cellHarness.getCell(0, 0)).toBe('')
    expect(cellHarness.getCell(0, 1)).toBe('b')
    expect(cellHarness.getHistoryLength()).toBe(1)

    // Row cut
    const rowHarness = createEditorHarness([
      [0, 0, 'r0c0'],
      [0, 1, 'r0c1'],
      [1, 0, 'r1c0'],
    ])
    const rowWritten: string[] = []
    await pressShortcut(
      'x',
      { kind: 'row', row: 0 },
      rowHarness.createContext({
        writeText: async (text) => {
          rowWritten.push(text)
        },
      }),
      { displayRowCount: 2, displayColCount: 2 },
    ).promise
    expect(rowWritten).toEqual(['r0c0\tr0c1'])
    expect(rowHarness.getCell(0, 0)).toBe('')
    expect(rowHarness.getCell(0, 1)).toBe('')
    expect(rowHarness.getCell(1, 0)).toBe('r1c0')
    expect(rowHarness.getHistoryLength()).toBe(1)

    // Column cut
    const colHarness = createEditorHarness([
      [0, 0, 'r0c0'],
      [1, 0, 'r1c0'],
      [0, 1, 'r0c1'],
    ])
    const colWritten: string[] = []
    await pressShortcut(
      'x',
      { kind: 'column', col: 0 },
      colHarness.createContext({
        writeText: async (text) => {
          colWritten.push(text)
        },
      }),
      { displayRowCount: 2, displayColCount: 2 },
    ).promise
    expect(colWritten).toEqual(['r0c0\nr1c0'])
    expect(colHarness.getCell(0, 0)).toBe('')
    expect(colHarness.getCell(1, 0)).toBe('')
    expect(colHarness.getCell(0, 1)).toBe('r0c1')
    expect(colHarness.getHistoryLength()).toBe(1)
  })

  it('書き込み待ちに対象セルを編集した場合、完了しても新しい値が消えない', async () => {
    // Given A1 に `a` があり、Ctrl+X の書き込みが保留中
    const harness = createEditorHarness([
      [0, 0, 'a'],
      [0, 1, 'b'],
    ])
    const deferred = createDeferred<void>()
    const ctx = harness.createContext({ writeText: () => deferred.promise })

    // When Ctrl+X の待機中に A1 を `new-a` に編集してから書き込みが完了する
    const { promise } = pressShortcut('x', { kind: 'cell', row: 0, col: 0 }, ctx)
    harness.editCell(0, 0, 'new-a')
    expect(harness.getHistoryLength()).toBe(1)

    deferred.resolve()
    await promise

    // Then A1 の新しい値 `new-a` が消えず、切り取りによる追加履歴も作られない
    expect(harness.getCell(0, 0)).toBe('new-a')
    expect(harness.getCell(0, 1)).toBe('b')
    expect(harness.getHistoryLength()).toBe(1)
  })

  it('書き込み待ちに文書を切り替えた場合、新しい文書の値が消えない', async () => {
    // Given doc-1 の A1 に `a` があり、Ctrl+X の書き込みが保留中
    const harness = createEditorHarness([[0, 0, 'a']], 'doc-1')
    const deferred = createDeferred<void>()
    const ctx = harness.createContext({ writeText: () => deferred.promise })

    // When 待機中に doc-2（A1 に `a`、B1 に `keep`）へ切り替えてから書き込みが完了する
    const { promise } = pressShortcut('x', { kind: 'cell', row: 0, col: 0 }, ctx)
    expect(harness.getCell(0, 0)).toBe('a')
    harness.switchDocument('doc-2', [
      [0, 0, 'a'],
      [0, 1, 'keep'],
    ])

    deferred.resolve()
    await promise

    // Then 新しい文書 doc-2 の A1 は消えず、履歴も変わらない
    expect(harness.getCell(0, 0)).toBe('a')
    expect(harness.getCell(0, 1)).toBe('keep')
    expect(harness.getHistoryLength()).toBe(0)
  })
})

describe('Acceptance (#79): 列見出しへの貼り付けで負の座標が混入し YTL を出力できなくなるのを防ぐ', () => {
  it('Scenario: 列見出しへの貼り付けで負の座標が混入し YTL を出力できなくなるのを防ぐ', async () => {
    // Given A1 に値があり、上矢印キーで A1 から列見出し（rowIdx: -1）にフォーカスを移した
    const session = new SpecEditorSession({
      environment: 'browser',
      readText: async () => '',
      writeText: async () => {},
    })
    const initialCells = new Map([[makeCellKey(0, 0), '元の値']])
    session.replaceWithYtl(initialCells)
    const readText = vi.fn(async () => 'bad\nchanged')
    const ctx: ClipboardActionContext = {
      getCellData: () => session.getSnapshot().cellData,
      getDocumentId: session.getDocumentId,
      applyCellDataUpdate: session.updateCellData,
      ensureDisplaySize: session.ensureDisplaySize,
      onMessage: session.setClipboardMessage,
      clipboard: { readText },
    }

    // When `bad` と `changed` の2行を列見出し（行 -1）に向けて貼り付け、YTL をダウンロードする
    const headerAnchor = resolvePasteAnchor({ kind: 'cell', row: -1, col: 0 }, -1, 0)
    const keyDown = pressShortcut('v', { kind: 'cell', row: -1, col: 0 }, ctx)
    await keyDown.promise
    const directResult = await performPaste({ row: -1, col: 0 }, ctx)

    // Then 表と履歴が変わらず、元の値を含む YTL を出力できる
    expect(headerAnchor).toBeNull()
    expect(keyDown.promise).toBeNull()
    expect(keyDown.getPrevented()).toBe(false)
    expect(directResult.ok).toBe(false)
    expect(readText).not.toHaveBeenCalled()
    expect(session.getSnapshot().cellData).toBe(initialCells)
    expect(session.getSnapshot().cellData.has('-1-0')).toBe(false)
    expect(session.getSnapshot().cellData.get(makeCellKey(0, 0))).toBe('元の値')
    expect(session.getSnapshot().canUndo).toBe(false)
    expect(session.getSnapshot().historyLength).toBe(0)

    const output = prepareYtlDownload({
      ...newYtlDocument(),
      cellData: session.getSnapshot().cellData,
    })
    const ytlText = new TextDecoder().decode(output.bytes)
    expect(ytlText).toContain('元の値')
    expect(ytlText).not.toContain('bad')
    expect(ytlText).not.toContain('changed')
  })

  it.each<{
    label: string
    selection: GridSelection | null
    rowIdx: number
    colFromArgs: number | null
  }>([
    { label: '選択なし + 負の行', selection: null, rowIdx: -1, colFromArgs: 0 },
    { label: '選択なし + 負の列', selection: null, rowIdx: 0, colFromArgs: -1 },
    { label: 'セル選択 + 負の行', selection: { kind: 'cell', row: -1, col: 0 }, rowIdx: -1, colFromArgs: 0 },
    { label: 'セル選択 + 負の列', selection: { kind: 'cell', row: 0, col: -1 }, rowIdx: 0, colFromArgs: -1 },
    { label: 'セル選択の行が負（rowIdx が 0 でも除外）', selection: { kind: 'cell', row: -1, col: 0 }, rowIdx: 0, colFromArgs: 0 },
    { label: '行選択 + 負の行（# 見出し）', selection: { kind: 'row', row: -1 }, rowIdx: -1, colFromArgs: null },
    { label: '行選択 + 負の列', selection: { kind: 'row', row: 0 }, rowIdx: 0, colFromArgs: -1 },
    { label: '列選択 + 負の行', selection: { kind: 'column', col: 0 }, rowIdx: -1, colFromArgs: 0 },
    { label: '列選択 + 負の列', selection: { kind: 'column', col: -1 }, rowIdx: 0, colFromArgs: -1 },
    { label: '範囲選択 + 負の行', selection: { kind: 'range', row0: -1, col0: 0, row1: 1, col1: 1 }, rowIdx: -1, colFromArgs: 0 },
    { label: '範囲選択 + 負の列', selection: { kind: 'range', row0: 0, col0: -1, row1: 1, col1: 1 }, rowIdx: 0, colFromArgs: -1 },
  ])('負の行または列を起点にしても無効な座標を追加せず A1 を上書きしない ($label)', async ({
    selection,
    rowIdx,
    colFromArgs,
  }) => {
    // Given A1 に既存の値がある
    const harness = createEditorHarness([[0, 0, '元のA1']])
    const readText = vi.fn(async () => 'bad\nchanged')
    const ctx = harness.createContext({ readText })

    // When 負の行または列を起点に貼り付け起点解決・ショートカット貼り付けを試みる
    expect(resolvePasteAnchor(selection, rowIdx, colFromArgs)).toBeNull()
    let prevented = false
    const promise = handleGridClipboardKeyDown(
      {
        key: 'v',
        mode: 'ACTIVE',
        ctrlOrMeta: true,
        rowIdx,
        colFromArgs,
        selection,
        displayRowCount: 5,
        displayColCount: 4,
        preventGridDefault: () => {
          prevented = true
        },
      },
      ctx,
    )
    await promise

    // Then 貼り付けは実行されず、無効な座標は追加されず、A1 と履歴が保たれる
    expect(promise).toBeNull()
    expect(prevented).toBe(false)
    expect(readText).not.toHaveBeenCalled()
    expect(harness.getCell(0, 0)).toBe('元のA1')
    expect(harness.getCell(-1, 0)).toBe('')
    expect(harness.getCell(0, -1)).toBe('')
    expect(harness.getHistoryLength()).toBe(0)
  })

  it.each([
    { label: '負の行', anchor: { row: -1, col: 0 } },
    { label: '負の列', anchor: { row: 0, col: -1 } },
    { label: '小数行', anchor: { row: 0.5, col: 0 } },
    { label: 'NaN 列', anchor: { row: 0, col: Number.NaN } },
  ])('performPaste に無効な座標（$label）を渡しても表と履歴を更新しない', async ({ anchor }) => {
    // Given A1 に既存の値がある
    const harness = createEditorHarness([[0, 0, '元のA1']])
    const readText = vi.fn(async () => 'bad\nchanged')
    const ctx = harness.createContext({ readText })

    // When 無効な座標で performPaste を直接呼び出す
    const result = await performPaste(anchor, ctx)

    // Then 失敗を返し、クリップボード読取・表更新・履歴追加・表示拡張を行わない
    expect(result.ok).toBe(false)
    expect(readText).not.toHaveBeenCalled()
    expect(harness.getCell(0, 0)).toBe('元のA1')
    expect(harness.getCell(-1, 0)).toBe('')
    expect(harness.getCell(0, -1)).toBe('')
    expect(harness.getHistoryLength()).toBe(0)
    expect(harness.getEnsureDisplayCalls()).toHaveLength(0)

    // A1 に戻った後は通常どおり貼り付けられる
    const validResult = await performPaste({ row: 0, col: 0 }, harness.createContext({
      readText: async () => 'pasted1\npasted2',
    }))
    expect(validResult.ok).toBe(true)
    expect(harness.getCell(0, 0)).toBe('pasted1')
    expect(harness.getCell(1, 0)).toBe('pasted2')
    expect(harness.getHistoryLength()).toBe(1)
  })
})

describe('Acceptance (#49): 貼り付けの完了時に別セルの編集を巻き戻さない', () => {
  it('Scenario: 貼り付けの完了時に別セルの編集を巻き戻さない', async () => {
    // Given B1 が `b` で、A1 への Ctrl+V の読み取りが保留中である
    const harness = createEditorHarness([[0, 1, 'b']])
    const deferred = createDeferred<string>()
    const ctx = harness.createContext({ readText: () => deferred.promise })
    const { promise } = pressShortcut('v', { kind: 'cell', row: 0, col: 0 }, ctx)

    // When B1 を `updated` に編集した後、読み取り結果 `pasted` が返る
    harness.editCell(0, 1, 'updated')
    deferred.resolve('pasted')
    const result = await promise

    // Then A1 は `pasted`、B1 は `updated` となる
    expect(result?.ok).toBe(true)
    expect(harness.getCell(0, 0)).toBe('pasted')
    expect(harness.getCell(0, 1)).toBe('updated')

    // Undo したときも B1 の編集は保たれる
    harness.undo()
    expect(harness.getCell(0, 0)).toBe('')
    expect(harness.getCell(0, 1)).toBe('updated')
  })

  it('異なる範囲への2回の貼り付けが逆順に完了しても対象外の変更が保たれる', async () => {
    // Given A1 と C1 への2回の貼り付けが保留中である
    const harness = createEditorHarness([[1, 1, 'stay']])
    const deferredFirst = createDeferred<string>()
    const deferredSecond = createDeferred<string>()
    let readCount = 0
    const ctx = harness.createContext({
      readText: () => {
        readCount += 1
        return readCount === 1 ? deferredFirst.promise : deferredSecond.promise
      },
    })

    // When A1 -> C1 の順で貼り付けを開始し、C1 -> A1 の逆順で完了する
    const pasteA = pressShortcut('v', { kind: 'cell', row: 0, col: 0 }, ctx)
    const pasteC = pressShortcut('v', { kind: 'cell', row: 0, col: 2 }, ctx)

    deferredSecond.resolve('c1\td1')
    await pasteC.promise

    deferredFirst.resolve('a1\tb1')
    await pasteA.promise

    // Then 双方の貼り付け結果と既存セルがすべて保たれる
    expect(harness.getCell(0, 0)).toBe('a1')
    expect(harness.getCell(0, 1)).toBe('b1')
    expect(harness.getCell(0, 2)).toBe('c1')
    expect(harness.getCell(0, 3)).toBe('d1')
    expect(harness.getCell(1, 1)).toBe('stay')
  })

  it('文書切り替え後の遅延完了は新しい表に反映しない', async () => {
    // Given doc-1 で A1 への貼り付けが保留中である
    const harness = createEditorHarness([[0, 0, 'doc1']], 'doc-1')
    const deferred = createDeferred<string>()
    const ctx = harness.createContext({ readText: () => deferred.promise })
    const { promise } = pressShortcut('v', { kind: 'cell', row: 0, col: 0 }, ctx)

    // When doc-2 へ切り替えた後、doc-1 の貼り付け読み取りが完了する
    harness.switchDocument('doc-2', [[0, 0, 'doc2']])
    deferred.resolve('stale-paste\tcol2\nrow2\trow2col2')
    await promise

    // Then doc-2 の表・表示サイズ・履歴は変わらない
    expect(harness.getCell(0, 0)).toBe('doc2')
    expect(harness.getCell(0, 1)).toBe('')
    expect(harness.getCell(1, 0)).toBe('')
    expect(harness.getHistoryLength()).toBe(0)
    expect(harness.getEnsureDisplayCalls()).toHaveLength(0)
  })

  it('読み取り拒否や API 未対応では表と履歴が変わらず、失敗理由を表示する', async () => {
    const failingClipboards: Array<ClipboardPort | null | undefined> = [
      { readText: () => Promise.reject(new Error('Clipboard read denied')) },
      undefined,
      {},
    ]

    for (const clipboard of failingClipboards) {
      // Given
      const harness = createEditorHarness([[0, 0, 'original']])

      // When
      const { promise } = pressShortcut(
        'v',
        { kind: 'cell', row: 0, col: 0 },
        harness.createContext(clipboard),
      )
      const result = await promise

      // Then
      expect(result?.ok).toBe(false)
      expect(harness.getCell(0, 0)).toBe('original')
      expect(harness.getHistoryLength()).toBe(0)
      expect(harness.getEnsureDisplayCalls()).toHaveLength(0)
      expect(harness.getLastMessage().length).toBeGreaterThan(0)
    }
  })
})

describe('範囲内の改行をセルの一部として貼り付ける', () => {
  it.each(['c', 'x'] as const)('Ctrl+%s で複数行・タブ・引用符を含む矩形がずれない', async key => {
    const value = '  手順1\r\n"確認"\n手順2\t完了  '
    const h = createEditorHarness([[0, 0, value], [0, 1, '"B"'], [1, 0, 'C'], [1, 1, 'D'], [4, 2, '範囲外']])
    let text = ''
    const ctx = h.createContext({ writeText: async t => { text = t }, readText: async () => text })
    await pressShortcut(key, { kind: 'range', row0: 1, col0: 1, row1: 0, col1: 0 }, ctx).promise
    await pressShortcut('v', { kind: 'cell', row: 2, col: 2 }, ctx).promise
    expect(h.getCell(0, 0)).toBe(key === 'x' ? '' : value)
    expect([h.getCell(2, 2), h.getCell(2, 3), h.getCell(3, 2), h.getCell(3, 3)]).toEqual([value, '"B"', 'C', 'D'])
    expect(h.getCell(4, 2)).toBe('範囲外')
    h.undo()
    expect(h.getCell(2, 2)).toBe('')
  })

  it('外部TSVの引用されたセル内改行と行末を区別し、閉じていない引用符は文字として扱う', async () => {
    const h = createEditorHarness([[2, 0, '残す']])
    const ctx = h.createContext({ readText: async () => '"a\nb"\tc\r\n"未完了\td\r\n' })
    await pressShortcut('v', { kind: 'cell', row: 0, col: 0 }, ctx).promise
    expect([h.getCell(0, 0), h.getCell(0, 1), h.getCell(1, 0), h.getCell(1, 1), h.getCell(2, 0)])
      .toEqual(['a\nb', 'c', '"未完了', 'd', '残す'])
  })
})

it('空の最終行を含む表内のコピーでは矩形を保ち、範囲外まで消さない', async () => {
  const h = createEditorHarness([[0, 0, 'one\ntwo'], [1, 1, '消す'], [2, 1, '消す'], [3, 1, '残す']])
  let text = ''
  const ctx = h.createContext({ writeText: async t => { text = t }, readText: async () => text })
  await pressShortcut('c', { kind: 'range', row0: 0, row1: 2, col0: 0, col1: 0 }, ctx).promise
  await pressShortcut('v', { kind: 'cell', row: 0, col: 1 }, ctx).promise
  expect([0, 1, 2, 3].map(i => h.getCell(i, 1))).toEqual(['one\ntwo', '', '', '残す'])
})

it('行末の空列を保持し、単独のCRでも次行の先頭文字を落とさない', async () => {
  const h = createEditorHarness([[0, 0, 'A'], [1, 0, 'B'], [3, 1, '消す'], [4, 0, '範囲外']])
  let text = ''
  const ctx = h.createContext({ writeText: async t => { text = t }, readText: async () => text })
  await pressShortcut('c', { kind: 'range', row0: 0, row1: 1, col0: 0, col1: 1 }, ctx).promise
  expect(text).toBe('A\t\nB\t')
  text = text.replace('\n', '\r')
  await pressShortcut('v', { kind: 'cell', row: 2, col: 0 }, ctx).promise
  expect([h.getCell(3, 0), h.getCell(3, 1), h.getCell(4, 0)]).toEqual(['B', '', '範囲外'])
})

describe('単一セルのプレーンテキストと引用付きTSVの区別', () => {
  it.each(['"hello"', '""', '"a""b"', '"""literal"""'])('外部の %j は両端の引用符まで保持する', async text => {
    const h = createEditorHarness([[0, 0, '元の値']])
    await pressShortcut('v', { kind: 'cell', row: 0, col: 0 }, h.createContext({ readText: async () => text })).promise
    expect(h.getCell(0, 0)).toBe(text)
    h.undo()
    expect(h.getCell(0, 0)).toBe('元の値')
  })

  it.each(['"hello"', '""', '', 'a\tb', 'a\n"b"'])('表内の単一セル %j も切り取りと貼り付けで往復する', async value => {
    const h = createEditorHarness([[0, 0, value], [0, 1, '上書き先'], [1, 1, '範囲外']])
    let text = ''
    const ctx = h.createContext({ writeText: async t => { text = t }, readText: async () => text })
    await pressShortcut('x', { kind: 'cell', row: 0, col: 0 }, ctx).promise
    if (value === '') expect(text).toBe('""\n')
    if (value === '""') expect(text).toBe('""')
    await pressShortcut('v', { kind: 'cell', row: 0, col: 1 }, ctx).promise
    expect(h.getCell(0, 1)).toBe(value)
    expect(h.getCell(1, 1)).toBe('範囲外')
  })
})

describe('Acceptance (#75): 切り取り完了時に未確定のセル入力を保持する', () => {
  it('Scenario: A1 の切り取り待機中に A1 が編集中（未確定）なら、完了時に A1 を消去しない', async () => {
    // Given A1 に `a`、B1 に `b` があり、A1 の切り取り書き込みが保留中
    const harness = createEditorHarness([
      [0, 0, 'a'],
      [0, 1, 'b'],
    ])
    const deferred = createDeferred<void>()
    let editingCell: { row: number; col: number } | null = null
    const ctx = harness.createContext(
      { writeText: () => deferred.promise },
      () => editingCell,
    )

    // When 書き込み完了前に A1 の未確定編集を開始し、その後書き込みが完了する
    const { promise } = pressShortcut('x', { kind: 'cell', row: 0, col: 0 }, ctx)
    editingCell = { row: 0, col: 0 }
    deferred.resolve()
    await promise

    // Then A1 は消去されず、余分な切り取り履歴も作られない
    expect(harness.getCell(0, 0)).toBe('a')
    expect(harness.getCell(0, 1)).toBe('b')
    expect(harness.getHistoryLength()).toBe(0)
  })

  it('Scenario: A1 の切り取り待機中に B1 が編集中（未確定）なら、A1 だけを切り取り B1 は保つ', async () => {
    // Given A1 に `a`、B1 に `b` があり、A1 の切り取り書き込みが保留中
    const harness = createEditorHarness([
      [0, 0, 'a'],
      [0, 1, 'b'],
    ])
    const deferred = createDeferred<void>()
    let editingCell: { row: number; col: number } | null = null
    const ctx = harness.createContext(
      { writeText: () => deferred.promise },
      () => editingCell,
    )

    // When 書き込み完了前に B1 の未確定編集を開始し、その後書き込みが完了する
    const { promise } = pressShortcut('x', { kind: 'cell', row: 0, col: 0 }, ctx)
    editingCell = { row: 0, col: 1 }
    deferred.resolve()
    await promise

    // Then A1 は切り取られ、B1 の既存値は保たれる
    expect(harness.getCell(0, 0)).toBe('')
    expect(harness.getCell(0, 1)).toBe('b')
    expect(harness.getHistoryLength()).toBe(1)
  })

  it('Scenario: 範囲切り取りの待機中に対象範囲内のセルが編集中なら、完了時に範囲を消去しない', async () => {
    // Given A1:B1 に値があり、範囲切り取りの書き込みが保留中
    const harness = createEditorHarness([
      [0, 0, 'a'],
      [0, 1, 'b'],
    ])
    const deferred = createDeferred<void>()
    let editingCell: { row: number; col: number } | null = null
    const ctx = harness.createContext(
      { writeText: () => deferred.promise },
      () => editingCell,
    )

    // When 書き込み完了前に B1 が編集中になり、その後書き込みが完了する
    const { promise } = pressShortcut(
      'x',
      { kind: 'range', row0: 0, col0: 0, row1: 0, col1: 1 },
      ctx,
    )
    editingCell = { row: 0, col: 1 }
    deferred.resolve()
    await promise

    // Then 範囲内のどのセルも消去されない
    expect(harness.getCell(0, 0)).toBe('a')
    expect(harness.getCell(0, 1)).toBe('b')
    expect(harness.getHistoryLength()).toBe(0)
  })

  it('Scenario: 切り取り待機中に編集を閉じた後で書き込みが完了すれば通常通り切り取る', async () => {
    // Given A1 に `a` があり、切り取り書き込みが保留中
    const harness = createEditorHarness([[0, 0, 'a']])
    const deferred = createDeferred<void>()
    let editingCell: { row: number; col: number } | null = null
    const ctx = harness.createContext(
      { writeText: () => deferred.promise },
      () => editingCell,
    )

    // When A1 の編集を開始してキャンセルしてから書き込みが完了する
    const { promise } = pressShortcut('x', { kind: 'cell', row: 0, col: 0 }, ctx)
    editingCell = { row: 0, col: 0 }
    editingCell = null
    deferred.resolve()
    await promise

    // Then A1 は通常通り切り取られる
    expect(harness.getCell(0, 0)).toBe('')
    expect(harness.getHistoryLength()).toBe(1)
  })

  it.each([
    { row: 0, col: 1 },
    { row: 2, col: 1 },
    { row: 1, col: 0 },
    { row: 1, col: 2 },
  ])('Scenario: 切り取り範囲外の隣接セル ($row, $col) が編集中でも対象セルは切り取る', async (outside) => {
    // Given B2 に値があり、切り取り書き込みが保留中
    const harness = createEditorHarness([[1, 1, 'b2']])
    const deferred = createDeferred<void>()
    const ctx = harness.createContext(
      { writeText: () => deferred.promise },
      () => outside,
    )

    // When 範囲外の隣接セルが編集中のまま書き込みが完了する
    const { promise } = pressShortcut('x', { kind: 'cell', row: 1, col: 1 }, ctx)
    deferred.resolve()
    await promise

    // Then B2 は切り取られる
    expect(harness.getCell(1, 1)).toBe('')
    expect(harness.getHistoryLength()).toBe(1)
  })
})

describe('Acceptance (#56): コピー範囲の空セルと外部テキストの行末を区別する', () => {
  const target = (): Array<[number, number, string]> => [
    [0, 1, 'b1'], [1, 1, 'b2'], [2, 1, 'b3'], [3, 1, 'b4'], [0, 2, 'c1'],
  ]

  it.each([
    { label: '末尾2行が空', first: 'a', column: false },
    { label: '全行が空', first: '', column: false },
    { label: '全行が空の列選択', first: '', column: true },
  ])('$label の1列3行をコピーすると範囲内の値だけを置き換える', async ({ first, column }) => {
    const harness = createEditorHarness(first ? [[0, 0, first], ...target()] : target())
    let text = ''
    const ctx = harness.createContext({
      writeText: async value => { text = value },
      readText: async () => text.replace(/\r?\n/g, '\r\n'),
    })
    const source: GridSelection = column
      ? { kind: 'column', col: 0 }
      : { kind: 'range', row0: 0, col0: 0, row1: 2, col1: 0 }
    const copy = pressShortcut('c', source, ctx, { displayRowCount: 3 })
    expect((await copy.promise)?.ok).toBe(true)
    const paste = pressShortcut('v', { kind: 'cell', row: 0, col: 1 }, ctx)
    expect((await paste.promise)?.ok).toBe(true)
    expect([0, 1, 2, 3].map(r => harness.getCell(r, 1))).toEqual([first, '', '', 'b4'])
    expect(harness.getCell(0, 2)).toBe('c1')
  })

  it.each([
    { text: 'a\r\n', expected: ['a', 'b2', 'b3', 'b4'] },
    { text: 'a\r\nb\r\n', expected: ['a', 'b', 'b3', 'b4'] },
    { text: 'a\r\n\r\n', expected: ['a', '', 'b3', 'b4'] },
  ])('外部テキスト $text の終端CRLFは追加行にしない', async ({ text, expected }) => {
    const harness = createEditorHarness(target())
    const ctx = harness.createContext({ readText: async () => text })
    const paste = pressShortcut('v', { kind: 'cell', row: 0, col: 1 }, ctx)
    expect((await paste.promise)?.ok).toBe(true)
    expect([0, 1, 2, 3].map(r => harness.getCell(r, 1))).toEqual(expected)
    expect(harness.getCell(0, 2)).toBe('c1')
  })

  it.each(['c', 'x', 'v'] as const)('EDIT モード中は Ctrl+%s を横取りしない', (key) => {
    const harness = createEditorHarness([[0, 0, 'original']])
    const writeText = vi.fn(async () => {})
    const readText = vi.fn(async () => 'pasted')
    let prevented = false
    const result = handleGridClipboardKeyDown(
      {
        key,
        mode: 'EDIT',
        ctrlOrMeta: true,
        rowIdx: 0,
        colFromArgs: 0,
        selection: { kind: 'cell', row: 0, col: 0 },
        displayRowCount: 3,
        displayColCount: 3,
        preventGridDefault: () => {
          prevented = true
        },
      },
      harness.createContext({ writeText, readText }),
    )
    expect(result).toBeNull()
    expect(prevented).toBe(false)
    expect(writeText).not.toHaveBeenCalled()
    expect(readText).not.toHaveBeenCalled()
    expect(harness.getCell(0, 0)).toBe('original')
  })
})
