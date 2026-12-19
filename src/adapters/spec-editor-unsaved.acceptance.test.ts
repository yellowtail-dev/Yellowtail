import { describe, expect, it } from 'vitest'
import { SpecEditorSession } from './spec-editor-session'
import { newYtlDocument, prepareYtlDownload } from './ytl-file'

const draft = '| id | value |\n| --- | --- |\n| A | original |'

function createSession(writeText = async () => {}) {
  return new SpecEditorSession({ environment: 'browser', readText: async () => draft, writeText })
}

function edit(session: SpecEditorSession, value: string) {
  session.updateCellData(cells => new Map(cells).set('0-1', value))
}

describe('Acceptance (#37): 未保存のセル変更を保護する', () => {
  it('開いたファイルを編集し、Undo で元に戻すと解除し、Redo で再び未保存になる', () => {
    // Given ファイルを開いた直後
    const session = createSession()
    session.replaceWithYtl(new Map([['0-1', 'original']]))
    expect(session.getSnapshot().hasUnsavedChanges).toBe(false)

    // When セルを編集し、Undo と Redo を行う
    // Then セルの内容に応じて未保存状態が切り替わる
    edit(session, 'edited')
    expect(session.getSnapshot().hasUnsavedChanges).toBe(true)
    session.undo()
    expect(session.getSnapshot().hasUnsavedChanges).toBe(false)
    session.redo()
    expect(session.getSnapshot().hasUnsavedChanges).toBe(true)
    edit(session, 'original')
    expect(session.getSnapshot().hasUnsavedChanges).toBe(false)
  })

  it('セルの削除を未保存として扱い、空文字と未入力のセルは区別しない', () => {
    // Given 値が1つ入っているファイル
    const session = createSession()
    session.replaceWithYtl(new Map([['0-1', 'original']]))

    // When 値のあるセルを削除する
    session.setCellData(new Map())
    // Then 削除は未保存の変更になる
    expect(session.getSnapshot().hasUnsavedChanges).toBe(true)

    // When 削除した値を戻して別のセルに空文字を入れる
    session.setCellData(new Map([['0-1', 'original'], ['0-2', '']]))
    // Then ファイルのセル内容と一致するので未保存状態を解除する
    expect(session.getSnapshot().hasUnsavedChanges).toBe(false)
  })

  it('書き込まれた下書きのセル内容を次の未保存判定の基準にする', async () => {
    // Given 下書きを変更して保存した状態
    const session = createSession()
    await session.load()
    edit(session, 'saved')
    expect((await session.save()).ok).toBe(true)
    expect(session.getSnapshot().hasUnsavedChanges).toBe(false)

    // When 保存より前の内容へ Undo してから Redo する
    // Then 保存した内容に戻った場合だけ未保存状態を解除する
    session.undo()
    expect(session.getSnapshot().hasUnsavedChanges).toBe(true)
    session.redo()
    expect(session.getSnapshot().hasUnsavedChanges).toBe(false)
  })

  it('保存中に Undo した場合も、実際に保存した内容との差を検出する', async () => {
    // Given 編集内容の保存がまだ完了していない下書き
    let finishWrite!: () => void
    const write = new Promise<void>(resolve => { finishWrite = resolve })
    const session = createSession(() => write)
    await session.load()
    edit(session, 'saving')
    const saving = session.save()

    // When Undo で読み込み時の内容に戻してから、先行する保存が完了する
    session.undo()
    expect(session.getSnapshot().hasUnsavedChanges).toBe(false)
    finishWrite()
    expect((await saving).ok).toBe(true)

    // Then いま表示中の内容は保存された内容と異なる
    expect(session.getSnapshot().hasUnsavedChanges).toBe(true)
    session.redo()
    expect(session.getSnapshot().hasUnsavedChanges).toBe(false)
  })

  it('表示の調整だけでは未保存にせず、ダウンロード用の出力を作っても編集を未保存のままにする', () => {
    // Given 新規ファイルの列幅、行高と表示範囲を調整した状態
    const doc = newYtlDocument()
    const session = createSession()
    session.replaceWithYtl(doc.cellData)
    session.setColWidths(new Map([[0, 200]]))
    session.setRowHeight(0, 50)
    session.expandNearBottom()
    expect(session.getSnapshot().hasUnsavedChanges).toBe(false)

    // When セルを編集してダウンロード用の出力を用意する
    edit(session, 'edited')
    expect(prepareYtlDownload({ ...doc, cellData: session.getLatestCellData() }).bytes.length).toBeGreaterThan(0)

    // Then 編集中のセルは未保存で、新規ファイルへ切り替えると解除される
    expect(session.getSnapshot().hasUnsavedChanges).toBe(true)
    session.replaceWithYtl(newYtlDocument().cellData)
    expect(session.getSnapshot().hasUnsavedChanges).toBe(false)
  })
})
