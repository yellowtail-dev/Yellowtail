import { describe, expect, it } from 'vitest'
import { makeCellKey } from '../core/cell-map'
import type { StorageAdapter } from '../core/storage/storage-adapter'
import { SpecEditorSession } from './spec-editor-session'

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

type WriteRule = (path: string, content: string) => Promise<void> | null
type ReadRule = (path: string) => Promise<string> | null

function createDelayableStorageAdapter(initial?: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial ?? {}))
  const writeRules: WriteRule[] = []
  const readRules: ReadRule[] = []
  const writeLog: Array<{ path: string; content: string }> = []

  const adapter: StorageAdapter = {
    environment: 'tauri',
    async readText(path: string): Promise<string> {
      for (const rule of readRules) {
        const result = rule(path)
        if (result !== null) {
          return result
        }
      }
      return store.get(path) ?? ''
    },
    async writeText(path: string, content: string): Promise<void> {
      writeLog.push({ path, content })
      for (const rule of writeRules) {
        const result = rule(path, content)
        if (result !== null) {
          await result
          store.set(path, content)
          return
        }
      }
      store.set(path, content)
    },
  }

  return {
    adapter,
    getStored: (path: string) => store.get(path) ?? '',
    setStored: (path: string, content: string) => {
      store.set(path, content)
    },
    addWriteRule: (rule: WriteRule) => {
      writeRules.push(rule)
    },
    addReadRule: (rule: ReadRule) => {
      readRules.push(rule)
    },
    getWriteLog: () => writeLog,
  }
}

function editCell(session: SpecEditorSession, row: number, col: number, value: string): void {
  session.updateCellData((current) => {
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

describe('Acceptance (#51): 非同期の読み込み・保存が遅れて完了しても最新の編集内容を守る', () => {
  it('Scenario: 非同期の読み込み・保存が遅れて完了しても最新の編集内容を守る', async () => {
    // Given 同じ保存先に `first` を保存し、完了を待たずに `second` の保存を要求する
    const storage = createDelayableStorageAdapter({
      'doc.spec': '| id | val |\n| --- | --- |\n| R1 | initial |',
    })
    const firstWriteDeferred = createDeferred<void>()
    let delayedFirst = false
    storage.addWriteRule((_path, content) => {
      if (!delayedFirst && content.includes('first')) {
        delayedFirst = true
        return firstWriteDeferred.promise
      }
      return null
    })

    const session = new SpecEditorSession(storage.adapter, 'doc.spec')
    await session.load()

    editCell(session, 0, 1, 'first')
    const firstSavePromise = session.save()

    editCell(session, 0, 1, 'second')
    const secondSavePromise = session.save()

    // 先行保存が未完了の間は未保存変更が保存済み扱いになっていない
    expect(session.getSnapshot().hasUnsavedChanges).toBe(true)

    // When 先行処理だけを遅らせて両方の保存を終える
    firstWriteDeferred.resolve()
    const [firstResult, secondResult] = await Promise.all([firstSavePromise, secondSavePromise])

    // Then 再読込した内容は `second` で、古い完了通知が未保存の変更を保存済みにしない
    expect(firstResult.ok).toBe(true)
    expect(secondResult.ok).toBe(true)
    expect(session.getSnapshot().saveStatus).toBe('saved')
    expect(session.getSnapshot().hasUnsavedChanges).toBe(false)

    const reloaded = new SpecEditorSession(storage.adapter, 'doc.spec')
    await reloaded.load()
    expect(reloaded.getSnapshot().cellData.get(makeCellKey(0, 1))).toBe('second')
  })

  it('保存中の再編集で古い保存完了通知が未保存の変更を保存済みにしない', async () => {
    // Given `first` の保存が保留中である
    const storage = createDelayableStorageAdapter({
      'doc.spec': '| id | val |\n| --- | --- |\n| R1 | initial |',
    })
    const firstDeferred = createDeferred<void>()
    storage.addWriteRule((_path, content) =>
      content.includes('first') ? firstDeferred.promise : null,
    )

    const session = new SpecEditorSession(storage.adapter, 'doc.spec')
    await session.load()

    editCell(session, 0, 1, 'first')
    const savePromise = session.save()

    // When 完了前に `second` へ再編集してから先行保存が完了する
    editCell(session, 0, 1, 'second')
    firstDeferred.resolve()
    await savePromise

    // Then 未保存状態が維持され、保存済み表示にならない
    const snap = session.getSnapshot()
    expect(snap.cellData.get(makeCellKey(0, 1))).toBe('second')
    expect(snap.hasUnsavedChanges).toBe(true)
    expect(snap.saveStatus).not.toBe('saved')
    expect(snap.saveMessage).not.toContain('保存しました')
  })

  it('読み込み中に入力を保護し、遅い応答で新しい編集や履歴を初期化しない', async () => {
    // Given 初期読み込みが遅れて保留中である
    const storage = createDelayableStorageAdapter({
      'doc.spec': '| id | val |\n| --- | --- |\n| OLD | from-storage |',
    })
    const loadDeferred = createDeferred<string>()
    let intercepted = false
    storage.addReadRule((path) => {
      if (!intercepted && path === 'doc.spec') {
        intercepted = true
        return loadDeferred.promise
      }
      return null
    })

    const session = new SpecEditorSession(storage.adapter, 'doc.spec')
    const loadPromise = session.load()

    // 読み込み中の保存は元データ保護のため実行されない
    const saveDuringLoad = await session.save()
    expect(saveDuringLoad.ok).toBe(false)
    expect(storage.getWriteLog()).toHaveLength(0)

    // When 読み込み中にセルを編集した後で、遅い初期読み込みが返る
    editCell(session, 0, 0, 'USER-TYPED')
    expect(session.getSnapshot().historyLength).toBe(1)

    loadDeferred.resolve('| id | val |\n| --- | --- |\n| OLD | from-storage |')
    await loadPromise

    // Then 編集したセルと履歴が初期化されない
    const snap = session.getSnapshot()
    expect(snap.cellData.get(makeCellKey(0, 0))).toBe('USER-TYPED')
    expect(snap.canUndo).toBe(true)
    expect(snap.historyLength).toBe(1)
  })

  it('別文書へ切り替えた後の遅い読み込み応答で新しい文書の編集や履歴を初期化しない', async () => {
    // Given doc-a の読み込みが遅れて保留中である
    const storage = createDelayableStorageAdapter({
      'doc-a.spec': '| id | val |\n| --- | --- |\n| A1 | from-a |',
      'doc-b.spec': '| id | val |\n| --- | --- |\n| B1 | from-b |',
    })
    const docADeferred = createDeferred<string>()
    storage.addReadRule((path) => (path === 'doc-a.spec' ? docADeferred.promise : null))

    const session = new SpecEditorSession(storage.adapter, 'doc-a.spec')
    const docALoadPromise = session.load()

    // When doc-b へ切り替えて読み込み・編集した後で、doc-a の遅い読み込みが返る
    await session.switchTarget(storage.adapter, 'doc-b.spec')
    expect(session.getSnapshot().cellData.get(makeCellKey(0, 0))).toBe('B1')

    editCell(session, 0, 1, 'edited-b')
    expect(session.getSnapshot().historyLength).toBe(1)

    docADeferred.resolve('| id | val |\n| --- | --- |\n| A1 | from-a |')
    await docALoadPromise

    // Then doc-b のセルと履歴が維持される
    const snap = session.getSnapshot()
    expect(snap.cellData.get(makeCellKey(0, 0))).toBe('B1')
    expect(snap.cellData.get(makeCellKey(0, 1))).toBe('edited-b')
    expect(snap.canUndo).toBe(true)
    expect(snap.historyLength).toBe(1)
  })

  it('先行保存の失敗後に再試行して保存でき、待機中の後続保存もブロックされない', async () => {
    // Given 先行の保存が失敗する
    const storage = createDelayableStorageAdapter({
      'doc.spec': '| id | val |\n| --- | --- |\n| R1 | initial |',
    })
    const firstFailDeferred = createDeferred<void>()
    let failOnce = true
    storage.addWriteRule(() => {
      if (failOnce) {
        failOnce = false
        return firstFailDeferred.promise
      }
      return null
    })

    const session = new SpecEditorSession(storage.adapter, 'doc.spec')
    await session.load()

    // When 失敗する保存の完了を待たずに新しい編集の保存を要求し、先行を失敗させる
    editCell(session, 0, 1, 'attempt-1')
    const firstPromise = session.save()

    editCell(session, 0, 1, 'attempt-2')
    const retryPromise = session.save()

    firstFailDeferred.reject(new Error('Disk full'))
    const [firstResult, retryResult] = await Promise.all([firstPromise, retryPromise])

    // Then 先行失敗後も後続の再試行が成功し、最新内容が保存される
    expect(firstResult.ok).toBe(false)
    expect(retryResult.ok).toBe(true)
    expect(session.getSnapshot().saveStatus).toBe('saved')
    expect(session.getSnapshot().hasUnsavedChanges).toBe(false)
    expect(storage.getStored('doc.spec')).toContain('attempt-2')
  })

  it.each(['成功', '失敗'])(
    '保存先の切り替え後に古い保存の%sが新しい文書の状態を変えない',
    async (completion) => {
      const storage = createDelayableStorageAdapter({
        'doc-a.spec': '| id | val |\n| --- | --- |\n| A1 | init-a |',
        'doc-b.spec': '| id | val |\n| --- | --- |\n| B1 | init-b |',
      })
      const pending = createDeferred<void>()
      storage.addWriteRule((path) => (path === 'doc-a.spec' ? pending.promise : null))
      const session = new SpecEditorSession(storage.adapter, 'doc-a.spec')
      await session.load()
      editCell(session, 0, 1, 'saved-a')
      const saveA = session.save()

      await session.switchTarget(storage.adapter, 'doc-b.spec')
      editCell(session, 0, 1, 'unsaved-b')
      const before = session.getSnapshot()
      if (completion === '成功') pending.resolve()
      else pending.reject(new Error('Disk full'))
      expect((await saveA).ok).toBe(completion === '成功')

      const after = session.getSnapshot()
      expect(after.cellData.get(makeCellKey(0, 1))).toBe('unsaved-b')
      expect(after.hasUnsavedChanges).toBe(true)
      expect(after.saveStatus).toBe(before.saveStatus)
      expect(after.saveMessage).toBe(before.saveMessage)
      expect(storage.getStored('doc-b.spec')).toContain('init-b')
      expect(storage.getStored('doc-a.spec')).toContain(completion === '成功' ? 'saved-a' : 'init-a')
    },
  )

  it('A→B→A で戻った後、保留中だった A の保存完了後に最新内容を再読込できる', async () => {
    const storage = createDelayableStorageAdapter({
      'doc-a.spec': '| id | val |\n| --- | --- |\n| A1 | initial-a |',
      'doc-b.spec': '| id | val |\n| --- | --- |\n| B1 | initial-b |',
    })
    const saveADeferred = createDeferred<void>()
    storage.addWriteRule((path) => (path === 'doc-a.spec' ? saveADeferred.promise : null))

    const session = new SpecEditorSession(storage.adapter, 'doc-a.spec')
    await session.load()
    editCell(session, 0, 1, 'latest-a')
    const saveAPromise = session.save()

    await session.switchTarget(storage.adapter, 'doc-b.spec')
    editCell(session, 0, 1, 'edited-b')
    const returning = session.switchTarget(storage.adapter, 'doc-a.spec')

    saveADeferred.resolve()
    expect((await saveAPromise).ok).toBe(true)
    await returning
    expect(session.getSnapshot().cellData.get(makeCellKey(0, 1))).toBe('latest-a')

    const reloaded = new SpecEditorSession(storage.adapter, 'doc-a.spec')
    await reloaded.load()
    expect(reloaded.getSnapshot().cellData.get(makeCellKey(0, 1))).toBe('latest-a')
  })
})
