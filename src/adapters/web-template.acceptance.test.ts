import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import App from '../App'
import { applyEditedColumnChanges } from '../components/cell-edit'
import {
  buildGridColumnSpecs,
  buildGridRows,
  buildRdgColumnWidths,
  columnWidthsToColWidths,
  gridColumnKey,
  parseGridColumnIndex,
} from '../components/spec-editor-columns'
import {
  resolveCopyBounds,
  resolvePasteAnchor,
  selectionToBounds,
} from '../components/spec-editor-clipboard'
import { WebFileToolbar } from '../components/WebFileToolbar'
import { makeCellKey } from '../core/cell-map'
import type { StorageAdapter } from '../core/storage/storage-adapter'
import { SpecEditorSession } from './spec-editor-session'
import {
  newTestSpecTemplateDocument,
  newYtlDocument,
  openYtlFile,
  prepareYtlDownload,
} from './ytl-file'

function createBrowserSession(initialDraft = ''): SpecEditorSession {
  const adapter: StorageAdapter = {
    environment: 'browser',
    readText: async () => initialDraft,
    writeText: async () => {},
    readDraft: async () => (initialDraft === '' ? null : initialDraft),
  }
  return new SpecEditorSession(adapter)
}

const mockFile = (name: string, bytes: Uint8Array) => ({
  name,
  arrayBuffer: (): Promise<ArrayBuffer> => Promise.resolve(new Uint8Array(bytes).buffer),
})

function extractButtonHtml(html: string, label: string): string {
  const buttons = html.match(/<button\b[\s\S]*?<\/button>/g) ?? []
  const matched = buttons.find((button) => button.includes(label))
  if (!matched) {
    throw new Error(`ボタン「${label}」が見つかりません: ${html}`)
  }
  return matched
}

describe('Acceptance (#36): テスト仕様書テンプレートとWeb版の基本操作', () => {
  it('Scenario: テンプレートから入力する - Web新規作成で1行目にテンプレート見出し、2行目以降が空の表を作り、1件入力して再表示できる', async () => {
    // Given Web版を開いている
    const session = createBrowserSession()
    await session.load()

    // When 新規作成を選ぶ
    const created = newTestSpecTemplateDocument()
    session.replaceWithYtl(created.cellData)

    // Then ID・テスト項目・操作手順・期待結果を入力できる空の表が表示される
    expect(created.name).toBe('untitled.ytl')
    expect(created.settings).toEqual({
      encoding: 'utf-8',
      bom: false,
      eol: 'lf',
      finalNewline: true,
    })
    const initial = session.getSnapshot()
    expect(initial.editingYtl).toBe(true)
    expect(initial.hasUnsavedChanges).toBe(false)
    expect(initial.canUndo).toBe(false)
    expect(initial.canRedo).toBe(false)
    expect(initial.cellData).toEqual(
      new Map([
        [makeCellKey(0, 0), 'ID'],
        [makeCellKey(0, 1), 'テスト項目'],
        [makeCellKey(0, 2), '操作手順'],
        [makeCellKey(0, 3), '期待結果'],
      ]),
    )
    expect(initial.cellData.has(makeCellKey(1, 0))).toBe(false)

    // When 2行目に1件目のテストケースを入力して保存し、開き直す
    session.updateCellData((current) => {
      const next = new Map(current)
      next.set(makeCellKey(1, 0), 'TC-001')
      next.set(makeCellKey(1, 1), 'ログイン')
      next.set(makeCellKey(1, 2), 'IDとパスワードを入力してログインを押す')
      next.set(makeCellKey(1, 3), 'ホーム画面が表示される')
      return next
    })
    const downloaded = prepareYtlDownload({
      ...created,
      name: 'login-test.ytl',
      cellData: session.getLatestCellData(),
    })
    const reopened = await openYtlFile(mockFile(downloaded.name, downloaded.bytes))

    // Then 保存したテンプレート見出しとテストケースが通常セルとして再表示される
    expect(reopened?.name).toBe('login-test.ytl')
    expect(reopened?.cellData).toEqual(
      new Map([
        [makeCellKey(0, 0), 'ID'],
        [makeCellKey(0, 1), 'テスト項目'],
        [makeCellKey(0, 2), '操作手順'],
        [makeCellKey(0, 3), '期待結果'],
        [makeCellKey(1, 0), 'TC-001'],
        [makeCellKey(1, 1), 'ログイン'],
        [makeCellKey(1, 2), 'IDとパスワードを入力してログインを押す'],
        [makeCellKey(1, 3), 'ホーム画面が表示される'],
      ]),
    )
  })

  it('Scenario: 初期値はWeb新規作成だけ - 空白ファイルを開く場合や旧下書きにはテンプレートを付け足さない', async () => {
    // Given 空白の .ytl ファイルと、旧下書き未保存・保存済みのセッション
    const emptyBytes = new TextEncoder().encode('@ver 0\n')
    const openedEmpty = await openYtlFile(mockFile('blank.ytl', emptyBytes))
    const emptyDoc = newYtlDocument()
    const draftSession = createBrowserSession('| a | b |\n| --- | --- |\n| 1 | 2 |')
    await draftSession.load()
    const freshDraftSession = createBrowserSession('')
    await freshDraftSession.load()

    // Then いずれにもテンプレート見出しが追加されない
    expect(emptyDoc.cellData.size).toBe(0)
    expect(openedEmpty?.cellData.size).toBe(0)
    expect(draftSession.getSnapshot().cellData).toEqual(
      new Map([
        [makeCellKey(0, 0), '1'],
        [makeCellKey(0, 1), '2'],
      ]),
    )
    expect(freshDraftSession.getSnapshot().cellData.get(makeCellKey(0, 0))).toBe('TC-001')
  })

  it('Scenario: 編集状態を把握する - 対象ファイル名と未保存の変更あり/変更なし、元に戻す・やり直すの操作状態を確認できる', async () => {
    // Given Web版でファイル（テンプレート文書）を開いている
    const session = createBrowserSession()
    await session.load()
    session.replaceWithYtl(newTestSpecTemplateDocument().cellData)

    const cleanHtml = renderToStaticMarkup(
      createElement(WebFileToolbar, {
        session,
        snapshot: session.getSnapshot(),
      }),
    )

    // Then 基本操作5つと製品名 YellowTail、ファイル名、変更なしが確認でき、元に戻す・やり直すは無効
    expect(cleanHtml).toContain('YellowTail')
    expect(cleanHtml).toContain('untitled.ytl')
    expect(cleanHtml).toContain('変更なし')
    expect(cleanHtml).not.toContain('未保存の変更あり')
    for (const label of ['新規作成', '開く', 'ダウンロード', '元に戻す', 'やり直す']) {
      expect(() => extractButtonHtml(cleanHtml, label)).not.toThrow()
    }
    expect(extractButtonHtml(cleanHtml, '元に戻す')).toContain('disabled')
    expect(extractButtonHtml(cleanHtml, 'やり直す')).toContain('disabled')

    // When セルを変更する
    session.updateCellData((current) => {
      const next = new Map(current)
      next.set(makeCellKey(1, 0), 'TC-001')
      return next
    })
    const dirtyHtml = renderToStaticMarkup(
      createElement(WebFileToolbar, {
        session,
        snapshot: session.getSnapshot(),
      }),
    )

    // Then 対象ファイル名と未保存の変更があることを確認でき、元に戻すが有効になる
    expect(dirtyHtml).toContain('untitled.ytl')
    expect(dirtyHtml).toContain('未保存の変更あり')
    expect(extractButtonHtml(dirtyHtml, '元に戻す')).not.toContain('disabled')
    expect(extractButtonHtml(dirtyHtml, 'やり直す')).toContain('disabled')

    // When 元に戻すを実行する
    session.undo()
    const undoneHtml = renderToStaticMarkup(
      createElement(WebFileToolbar, {
        session,
        snapshot: session.getSnapshot(),
      }),
    )

    // Then 変更なしに戻り、やり直す が有効になる
    expect(undoneHtml).toContain('変更なし')
    expect(undoneHtml).not.toContain('未保存の変更あり')
    expect(extractButtonHtml(undoneHtml, '元に戻す')).toContain('disabled')
    expect(extractButtonHtml(undoneHtml, 'やり直す')).not.toContain('disabled')

    // When やり直すを実行する
    session.redo()
    const redoneHtml = renderToStaticMarkup(
      createElement(WebFileToolbar, {
        session,
        snapshot: session.getSnapshot(),
      }),
    )
    expect(redoneHtml).toContain('未保存の変更あり')
  })

  it('Scenario: 内部実装の説明やJSONプレビューがWeb版に出ず、columnHeadersが空でも列A〜Dを描画できる', async () => {
    const session = createBrowserSession()
    await session.load()
    session.replaceWithYtl(newTestSpecTemplateDocument().cellData)
    const snap = session.getSnapshot()

    const html = renderToStaticMarkup(
      createElement(App, {
        webToolbar: createElement(WebFileToolbar, { session, snapshot: snap }),
        columnHeaders: [],
        cellData: snap.cellData,
        displayRowCount: 4,
        displayColCount: 4,
        colWidths: snap.colWidths,
        rowHeights: snap.rowHeights,
        rowsForExport: snap.rowsForExport,
        loadStatus: snap.loadStatus,
        loadErrorMessage: snap.loadErrorMessage,
        saveMessage: snap.saveMessage,
        clipboardMessage: snap.clipboardMessage,
        storageEnvironment: snap.storageEnvironment,
        onCellDataChange: session.setCellData,
        onColWidthsChange: session.setColWidths,
        onExpandNearBottom: session.expandNearBottom,
        onExpandNearRight: session.expandNearRight,
        onEnsureDisplaySize: session.ensureDisplaySize,
        onRowHeightChange: session.setRowHeight,
        onSave: () => {},
      }),
    )

    expect(html).not.toContain('StorageAdapter')
    expect(html).not.toContain('Sparse cell map')
    expect(html).not.toContain('JSON Preview')
    expect(html).not.toContain('Markdown Preview')
    expect(html).not.toContain('No table data found.')
    // RDG は仮想スクロールで幅0のSSR時に先頭列だけ実体化するため、全列数(1行番号+4データ列)と先頭列識別子を確認する。
    expect(html).toContain('aria-colcount="5"')
    expect(html).toContain('data-measuring-cell-key="col:0"')
    expect(html).toContain('>A<')
    expect(html).toContain('>ID<')
  })

  it('Scenario: A・B・C…の列表示と内部列識別子が入力値から独立し、同名・空見出しの編集・選択・列幅・Undo/Redoが機能する', async () => {
    // Given テンプレートを作成し、1行目の見出しを同名・空・特殊文字列に変更する
    const session = createBrowserSession()
    await session.load()
    session.replaceWithYtl(newTestSpecTemplateDocument().cellData)

    const colSpecs = buildGridColumnSpecs(6)
    expect(colSpecs.map((c) => c.label)).toEqual(['A', 'B', 'C', 'D', 'E', 'F'])
    expect(colSpecs.map((c) => c.key)).toEqual(['col:0', 'col:1', 'col:2', 'col:3', 'col:4', 'col:5'])
    expect(parseGridColumnIndex(gridColumnKey(1), 6)).toBe(1)

    // When B1 を A1 と同名の「ID」にし、C1 を空文字にし、D1 を __proto__ に編集する
    const rowsAfterB1 = buildGridRows(session.getLatestCellData(), 3, 6)
    rowsAfterB1[0][gridColumnKey(1)] = 'ID'
    session.updateCellData((current) =>
      applyEditedColumnChanges(current, rowsAfterB1, [0], gridColumnKey(1), 1),
    )

    const rowsAfterC1 = buildGridRows(session.getLatestCellData(), 3, 6)
    rowsAfterC1[0][gridColumnKey(2)] = ''
    session.updateCellData((current) =>
      applyEditedColumnChanges(current, rowsAfterC1, [0], gridColumnKey(2), 2),
    )

    const rowsAfterD1 = buildGridRows(session.getLatestCellData(), 3, 6)
    rowsAfterD1[0][gridColumnKey(3)] = '__proto__'
    session.updateCellData((current) =>
      applyEditedColumnChanges(current, rowsAfterD1, [0], gridColumnKey(3), 3),
    )

    // Then 同名・空・特殊見出しでも各列の値が独立して保持され、選択・列幅も列番号で独立動作する
    expect(session.getLatestCellData().get(makeCellKey(0, 0))).toBe('ID')
    expect(session.getLatestCellData().get(makeCellKey(0, 1))).toBe('ID')
    expect(session.getLatestCellData().has(makeCellKey(0, 2))).toBe(false)
    expect(session.getLatestCellData().get(makeCellKey(0, 3))).toBe('__proto__')

    // 選択（同名列B・空見出し列C）
    expect(selectionToBounds({ kind: 'column', col: 1 }, 10, 6)).toEqual({
      row0: 0,
      col0: 1,
      row1: 9,
      col1: 1,
    })
    expect(resolveCopyBounds({ kind: 'cell', row: 0, col: 2 }, 0, 2, 10, 6)).toEqual({
      row0: 0,
      col0: 2,
      row1: 0,
      col1: 2,
    })
    expect(resolvePasteAnchor({ kind: 'column', col: 2 }, 0, 2)).toEqual({ row: 0, col: 2 })

    // 列幅（同名列B・空見出し列Cの列幅変更と復元）
    const rdgWidths = buildRdgColumnWidths(new Map([[1, 180], [2, 240]]), 6)
    expect(rdgWidths.get(gridColumnKey(1))?.width).toBe(180)
    expect(rdgWidths.get(gridColumnKey(2))?.width).toBe(240)
    const convertedWidths = columnWidthsToColWidths(rdgWidths, 6)
    session.setColWidths(convertedWidths)
    expect(session.getSnapshot().colWidths.get(1)).toBe(180)
    expect(session.getSnapshot().colWidths.get(2)).toBe(240)

    // Undo / Redo（列幅 → D1 → C1空見出し → B1同名見出し）
    session.undo()
    expect(session.getSnapshot().colWidths.get(1)).toBeUndefined()
    session.undo()
    expect(session.getLatestCellData().get(makeCellKey(0, 3))).toBe('期待結果')
    session.undo()
    expect(session.getLatestCellData().get(makeCellKey(0, 2))).toBe('操作手順')
    session.undo()
    expect(session.getLatestCellData().get(makeCellKey(0, 1))).toBe('テスト項目')
    expect(session.getSnapshot().hasUnsavedChanges).toBe(false)

    session.redo()
    session.redo()
    session.redo()
    session.redo()
    expect(session.getLatestCellData().get(makeCellKey(0, 1))).toBe('ID')
    expect(session.getLatestCellData().has(makeCellKey(0, 2))).toBe(false)
    expect(session.getLatestCellData().get(makeCellKey(0, 3))).toBe('__proto__')
    expect(session.getSnapshot().colWidths.get(1)).toBe(180)

    // 保存と再読み込みでも同名・空見出しがセルとして保持される
    const downloaded = prepareYtlDownload({
      ...newTestSpecTemplateDocument(),
      name: 'dup-empty.ytl',
      cellData: session.getLatestCellData(),
    })
    const reopened = await openYtlFile(mockFile(downloaded.name, downloaded.bytes))
    expect(reopened?.cellData.get(makeCellKey(0, 0))).toBe('ID')
    expect(reopened?.cellData.get(makeCellKey(0, 1))).toBe('ID')
    expect(reopened?.cellData.has(makeCellKey(0, 2))).toBe(false)
    expect(reopened?.cellData.get(makeCellKey(0, 3))).toBe('__proto__')
  })
})
