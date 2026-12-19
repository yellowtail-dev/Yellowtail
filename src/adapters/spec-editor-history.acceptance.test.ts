import { describe, expect, it } from 'vitest'
import {
  beginRowResizeDrag,
  finishRowResizeDrag,
  updateRowResizeDrag,
} from '../components/row-resize'
import {
  performPaste,
  type ClipboardActionContext,
} from '../components/spec-editor-clipboard'
import { DEFAULT_HEIGHT, makeCellKey } from '../core/cell-map'
import { SpecEditorSession } from './spec-editor-session'

function createSession() {
  return new SpecEditorSession({
    environment: 'browser',
    readText: async () => '',
    writeText: async () => {},
  })
}

function createPasteContext(session: SpecEditorSession, text: string): ClipboardActionContext {
  return {
    getCellData: session.getLatestCellData,
    getDocumentId: session.getDocumentId,
    applyCellDataUpdate: session.updateCellData,
    ensureDisplaySize: session.ensureDisplaySize,
    onMessage: session.setClipboardMessage,
    clipboard: { readText: async () => text },
  }
}

describe('Acceptance (#55): 貼り付けとサイズ変更を操作単位で取り消し、スクロール後もやり直せるようにする', () => {
  it('Scenario: 貼り付けとサイズ変更を操作単位で取り消し、スクロール後もやり直せるようにする', async () => {
    // Given 100行20列の表に101行目と21列目まで届く貼り付けをした
    const session = createSession()
    session.replaceWithYtl(new Map())
    expect(session.getSnapshot()).toMatchObject({
      gridRowCount: 100,
      gridColCount: 20,
      canUndo: false,
      canRedo: false,
      historyLength: 0,
    })

    const pasteResult = await performPaste(
      { row: 99, col: 19 },
      createPasteContext(session, 'R100C20\tR100C21\nR101C20\tR101C21'),
    )
    expect(pasteResult.ok).toBe(true)
    expect(session.getSnapshot()).toMatchObject({
      gridRowCount: 101,
      gridColCount: 21,
      canUndo: true,
      canRedo: false,
      historyLength: 1,
    })
    expect(session.getSnapshot().cellData.get(makeCellKey(99, 19))).toBe('R100C20')
    expect(session.getSnapshot().cellData.get(makeCellKey(100, 20))).toBe('R101C21')

    // When 一度 Undo してから表示端までスクロールする
    session.undo()

    // Then Undo 直後に値とサイズが元に戻り、スクロールの後も貼り付けを Redo できる
    const afterUndo = session.getSnapshot()
    expect(afterUndo).toMatchObject({
      gridRowCount: 100,
      gridColCount: 20,
      canUndo: false,
      canRedo: true,
      historyLength: 0,
    })
    expect(afterUndo.columnHeaders).toHaveLength(20)
    expect(afterUndo.cellData.has(makeCellKey(99, 19))).toBe(false)
    expect(afterUndo.cellData.has(makeCellKey(100, 20))).toBe(false)

    session.expandNearBottom()
    session.expandNearRight()

    const afterScroll = session.getSnapshot()
    expect(afterScroll.gridRowCount).toBe(150)
    expect(afterScroll.gridColCount).toBe(30)
    expect(afterScroll.canUndo).toBe(false)
    expect(afterScroll.canRedo).toBe(true)
    expect(afterScroll.historyLength).toBe(0)

    session.redo()

    const afterRedo = session.getSnapshot()
    expect(afterRedo.cellData.get(makeCellKey(99, 19))).toBe('R100C20')
    expect(afterRedo.cellData.get(makeCellKey(99, 20))).toBe('R100C21')
    expect(afterRedo.cellData.get(makeCellKey(100, 19))).toBe('R101C20')
    expect(afterRedo.cellData.get(makeCellKey(100, 20))).toBe('R101C21')
    expect(afterRedo.gridRowCount).toBeGreaterThanOrEqual(101)
    expect(afterRedo.gridColCount).toBeGreaterThanOrEqual(21)
    expect(afterRedo.columnHeaders.length).toBe(afterRedo.gridColCount)
    expect(afterRedo.canUndo).toBe(true)
    expect(afterRedo.canRedo).toBe(false)
    expect(afterRedo.historyLength).toBe(1)
  })

  it('範囲外への貼り付けで200万セル制限を超える場合は値・サイズ・履歴を変更せずに拒否する', async () => {
    // Given 2000行1000列（200万セル上限）の表がある
    const session = createSession()
    const cells = new Map([[makeCellKey(1999, 999), '既存']])
    session.replaceWithYtl(cells)

    // When 2001行目・1001列目へはみ出す貼り付けを試みる
    const result = await performPaste(
      { row: 1999, col: 999 },
      createPasteContext(session, 'A\tB\nC\tD'),
    )

    // Then 拒否され、値・サイズ・履歴が変わらない
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('200万')
    expect(session.getSnapshot()).toMatchObject({
      gridRowCount: 2000,
      gridColCount: 1000,
      canUndo: false,
      canRedo: false,
      historyLength: 0,
    })
    expect(session.getSnapshot().cellData).toBe(cells)
  })

  it('200万セル上限付近で Undo 後にスクロール自動拡張してから Redo しても上限を維持する', async () => {
    // Given 2000行999列の表に1000列目まで届く貼り付けをした（200万セルちょうど）
    const session = createSession()
    session.replaceWithYtl(new Map([[makeCellKey(1999, 998), '基準']]))
    expect(session.getSnapshot()).toMatchObject({ gridRowCount: 2000, gridColCount: 999 })

    const pasteResult = await performPaste(
      { row: 1999, col: 998 },
      createPasteContext(session, '左\t右'),
    )
    expect(pasteResult.ok).toBe(true)
    expect(session.getSnapshot()).toMatchObject({
      gridRowCount: 2000,
      gridColCount: 1000,
      historyLength: 1,
    })

    // When Undo して下端へスクロール（2002行999列へ自動拡張）してから Redo する
    session.undo()
    expect(session.getSnapshot()).toMatchObject({
      gridRowCount: 2000,
      gridColCount: 999,
      canUndo: false,
      canRedo: true,
    })
    session.expandNearBottom()
    expect(session.getSnapshot()).toMatchObject({
      gridRowCount: 2002,
      gridColCount: 999,
      canUndo: false,
      canRedo: true,
    })
    session.redo()

    // Then 貼り付け値が復元され、表示セル数は200万を超えない
    const afterRedo = session.getSnapshot()
    expect(afterRedo.cellData.get(makeCellKey(1999, 999))).toBe('右')
    expect(afterRedo.gridRowCount * afterRedo.gridColCount).toBeLessThanOrEqual(2_000_000)
    expect(afterRedo.gridRowCount).toBeGreaterThanOrEqual(2000)
    expect(afterRedo.gridColCount).toBeGreaterThanOrEqual(1000)
    expect(afterRedo.canRedo).toBe(false)
  })

  it('1回の行高ドラッグは複数回の移動を経ても1回の Undo で元に戻る', () => {
    // Given 行0の高さが既定値（25px）の表がある
    const session = createSession()
    session.replaceWithYtl(new Map([[makeCellKey(0, 0), 'A1']]))
    const docId = session.getDocumentId()

    // When 行高ハンドルをドラッグして複数回移動したあとに離す
    let drag = beginRowResizeDrag(1, 0, 100, DEFAULT_HEIGHT, docId)
    drag = updateRowResizeDrag(drag, 112)
    expect(drag.currentH).toBe(DEFAULT_HEIGHT + 12)
    expect(session.getSnapshot().historyLength).toBe(0)

    drag = updateRowResizeDrag(drag, 128)
    expect(drag.currentH).toBe(DEFAULT_HEIGHT + 28)
    expect(session.getSnapshot().historyLength).toBe(0)

    drag = updateRowResizeDrag(drag, 145)
    expect(drag.currentH).toBe(DEFAULT_HEIGHT + 45)
    expect(session.getSnapshot().historyLength).toBe(0)

    const committed = finishRowResizeDrag(drag, 145, session.getDocumentId(), session.setRowHeight)

    // Then 確定時に履歴が1件だけ増え、1回の Undo で元に戻る
    expect(committed).toBe(true)
    expect(session.getSnapshot()).toMatchObject({
      historyLength: 1,
      canUndo: true,
      canRedo: false,
    })
    expect(session.getSnapshot().rowHeights.get(0)).toBe(DEFAULT_HEIGHT + 45)

    session.undo()
    expect(session.getSnapshot()).toMatchObject({
      historyLength: 0,
      canUndo: false,
      canRedo: true,
    })
    expect(session.getSnapshot().rowHeights.has(0)).toBe(false)

    session.redo()
    expect(session.getSnapshot()).toMatchObject({
      historyLength: 1,
      canUndo: true,
      canRedo: false,
    })
    expect(session.getSnapshot().rowHeights.get(0)).toBe(DEFAULT_HEIGHT + 45)
  })

  it('1編集 → Undo → Redo の後に余分な Redo が残らない', () => {
    // Given 初期状態の表がある
    const session = createSession()
    session.replaceWithYtl(new Map([[makeCellKey(0, 0), '初期値']]))

    // When 1回編集してから Undo → Redo を行う
    session.updateCellData((current) => new Map(current).set(makeCellKey(0, 0), '編集後'))
    expect(session.getSnapshot()).toMatchObject({
      canUndo: true,
      canRedo: false,
      historyLength: 1,
    })

    session.undo()
    expect(session.getSnapshot()).toMatchObject({
      canUndo: false,
      canRedo: true,
      historyLength: 0,
    })
    expect(session.getSnapshot().cellData.get(makeCellKey(0, 0))).toBe('初期値')

    session.redo()

    // Then 編集後の値に戻り、余分な Redo が残らない
    const afterRedo = session.getSnapshot()
    expect(afterRedo.cellData.get(makeCellKey(0, 0))).toBe('編集後')
    expect(afterRedo).toMatchObject({
      canUndo: true,
      canRedo: false,
      historyLength: 1,
    })

    // 追加の Redo を呼んでも状態が変わらない
    session.redo()
    expect(session.getSnapshot()).toBe(afterRedo)
  })

  it('Undo 後に下端だけスクロールして Redo しても列拡張と貼り付け値が復元され、再 Undo で100行20列へ戻る', async () => {
    const session = createSession()
    session.replaceWithYtl(new Map())

    await performPaste(
      { row: 99, col: 19 },
      createPasteContext(session, 'A\tB\nC\tD'),
    )
    session.undo()
    expect(session.getSnapshot()).toMatchObject({ gridRowCount: 100, gridColCount: 20, canRedo: true })

    session.expandNearBottom()
    expect(session.getSnapshot()).toMatchObject({ gridRowCount: 150, gridColCount: 20, canRedo: true })

    session.redo()
    expect(session.getSnapshot()).toMatchObject({
      gridRowCount: 150,
      gridColCount: 21,
      canUndo: true,
      canRedo: false,
    })
    expect(session.getSnapshot().cellData.get(makeCellKey(100, 20))).toBe('D')

    session.undo()
    expect(session.getSnapshot()).toMatchObject({
      gridRowCount: 100,
      gridColCount: 20,
      canUndo: false,
      canRedo: true,
    })
    expect(session.getSnapshot().cellData.has(makeCellKey(100, 20))).toBe(false)
  })

  it('スクロール拡張先のセル編集を含む複数手を Undo → Redo してもセルが表示範囲外に隠れない', async () => {
    const session = createSession()
    session.replaceWithYtl(new Map())

    await performPaste(
      { row: 99, col: 19 },
      createPasteContext(session, 'P1\tP2\nP3\tP4'),
    )
    session.expandNearBottom()
    expect(session.getSnapshot().gridRowCount).toBe(151)

    session.updateCellData((current) => new Map(current).set(makeCellKey(120, 0), '遠いセル'))
    expect(session.getSnapshot().historyLength).toBe(2)

    session.undo()
    session.undo()
    expect(session.getSnapshot()).toMatchObject({ gridRowCount: 100, gridColCount: 20, canUndo: false, canRedo: true })

    session.redo()
    expect(session.getSnapshot()).toMatchObject({ gridRowCount: 101, gridColCount: 21, canRedo: true })

    session.redo()
    expect(session.getSnapshot().cellData.get(makeCellKey(120, 0))).toBe('遠いセル')
    expect(session.getSnapshot().gridRowCount).toBeGreaterThanOrEqual(121)
    expect(session.getSnapshot().canRedo).toBe(false)
  })

  it('行高ドラッグの境界条件（元に戻す・下限クランプ・複数行セル下限・文書切替）で不要な履歴を作らない', () => {
    const session = createSession()
    session.replaceWithYtl(new Map([[makeCellKey(0, 0), '1行目\n2行目']]))
    const docId = session.getDocumentId()

    // 動かして元の高さへ戻して離した場合は履歴が増えない
    let drag = beginRowResizeDrag(1, 1, 100, DEFAULT_HEIGHT, docId)
    drag = updateRowResizeDrag(drag, 130)
    expect(finishRowResizeDrag(drag, 100, session.getDocumentId(), session.setRowHeight)).toBe(false)
    expect(session.getSnapshot().historyLength).toBe(0)

    // 複数行セル（最小高50px）を上に縮めようとしても50pxにクランプされ履歴が増えない
    let multilineDrag = beginRowResizeDrag(2, 0, 100, 50, docId, 50)
    multilineDrag = updateRowResizeDrag(multilineDrag, 60)
    expect(multilineDrag.currentH).toBe(50)
    expect(finishRowResizeDrag(multilineDrag, 60, session.getDocumentId(), session.setRowHeight)).toBe(false)
    expect(session.getSnapshot().historyLength).toBe(0)

    // 通常行の下限クランプ（MIN_ROW_HEIGHT = 18px）
    let shrinkDrag = beginRowResizeDrag(3, 1, 100, DEFAULT_HEIGHT, docId)
    shrinkDrag = updateRowResizeDrag(shrinkDrag, 10)
    expect(shrinkDrag.currentH).toBe(18)
    expect(finishRowResizeDrag(shrinkDrag, 10, session.getDocumentId(), session.setRowHeight)).toBe(true)
    expect(session.getSnapshot().rowHeights.get(1)).toBe(18)
    expect(session.getSnapshot().historyLength).toBe(1)

    // ドラッグ中に文書が切り替わったら確定しない
    const staleDrag = beginRowResizeDrag(4, 1, 100, 18, session.getDocumentId())
    session.replaceWithYtl(new Map())
    expect(finishRowResizeDrag(staleDrag, 160, session.getDocumentId(), session.setRowHeight)).toBe(false)
    expect(session.getSnapshot().historyLength).toBe(0)
    expect(session.getSnapshot().rowHeights.has(1)).toBe(false)
  })
})
