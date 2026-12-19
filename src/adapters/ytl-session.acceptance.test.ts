import { expect, it, vi } from 'vitest'
import { SpecEditorSession } from './spec-editor-session'

it.each(['\n', '\r\n', '\r'])('セル内改行 %j を失う下書き保存を中止し、編集と直前の保存内容を保つ', async eol => {
  const writeText = vi.fn(async () => {})
  const session = new SpecEditorSession({ environment: 'browser', readText: async () => '', writeText })
  await session.load()
  session.setCellData(new Map([['0-0', '前回']]))
  expect((await session.save()).ok).toBe(true)
  const edited = new Map([['0-0', '前回'], ['0-1', 'first' + eol + 'second']])
  session.setCellData(edited)
  expect(await session.save()).toMatchObject({
    ok: false, reason: expect.stringContaining('.ytl'),
    failure: { code: 'draft-multiline', placement: { row: 0, column: 1 } },
  })
  expect(writeText).toHaveBeenCalledTimes(1)
  expect(session.getSnapshot()).toMatchObject({
    saveStatus: 'error', hasUnsavedChanges: true, cellData: edited, canUndo: true,
  })
  session.setCellData(new Map([['0-0', '再試行']]))
  expect((await session.save()).ok).toBe(true)
  expect(session.getSnapshot().hasUnsavedChanges).toBe(false)
})

it('表示範囲を超えるファイルは現在の編集と履歴を残して拒否する', () => {
  const session = new SpecEditorSession({ environment: 'browser', readText: async () => '', writeText: async () => {} })
  session.replaceWithYtl(new Map())
  session.setCellData(new Map([['0-0', '編集中']]))
  const before = session.getSnapshot()
  expect(() => session.replaceWithYtl(new Map([['900000000-25', '値']]))).toThrow(RangeError)
  expect(session.getSnapshot()).toBe(before)
  expect(session.getSnapshot().canUndo).toBe(true)
})

it.each([
  { lastCell: '1998-999', expand: 'expandNearBottom' },
  { lastCell: '1999-998', expand: 'expandNearRight' },
] as const)('スクロールで200万セルの上限まで表示範囲を拡張する ($expand)', ({ lastCell, expand }) => {
  const session = new SpecEditorSession({
    environment: 'browser',
    readText: async () => '',
    writeText: async () => {},
  })
  session.replaceWithYtl(new Map([[lastCell, '値']]))

  session[expand]()
  const expanded = session.getSnapshot()
  expect(expanded).toMatchObject({ gridRowCount: 2000, gridColCount: 1000, canUndo: false, canRedo: false })
  session[expand]()
  expect(session.getSnapshot()).toBe(expanded)
})

it('白紙を新規作成するとサンプル・前の編集履歴を引き継がず、旧下書きを上書きしない', async () => {
  const writeText = vi.fn(async () => {})
  const session = new SpecEditorSession({ environment: 'browser', readText: async () => '', writeText })
  await session.load()
  session.setCellData(new Map([['0-0', '編集']]))
  const previous = session.getDocumentId()
  session.replaceWithYtl(new Map())
  expect(session.getDocumentId()).not.toBe(previous)
  expect(session.getSnapshot()).toMatchObject({ cellData: new Map(), canUndo: false, canRedo: false })
  session.setCellData(new Map([['0-0', '新規']]))
  expect((await session.save()).ok).toBe(false)
  expect(writeText).not.toHaveBeenCalled()
})

it('旧下書きが遅れて届いても開いたファイルの内容と履歴を維持する', async () => {
  let finish!: (text: string) => void
  const pending = new Promise<string>(resolve => { finish = resolve })
  const session = new SpecEditorSession({
    environment: 'browser', readText: () => pending, writeText: async () => {},
  })
  const loading = session.load()
  session.replaceWithYtl(new Map([['100-25', '遠いセル']]))
  session.setCellData(new Map([['100-25', '変更']]))
  finish('| a |\n| --- |\n| 古い値 |')
  await loading
  expect(session.getSnapshot().cellData.get('100-25')).toBe('変更')
  expect(session.getSnapshot().gridRowCount).toBeGreaterThan(100)
  expect(session.getSnapshot().gridColCount).toBeGreaterThan(25)
  session.undo()
  expect(session.getSnapshot().cellData.get('100-25')).toBe('遠いセル')
})
