import { describe, expect, it } from 'vitest'
import { makeCellKey } from '../core/cell-map'
import { readYtlBytes } from '../core/io/ytl-bytes'
import type { BrowserStoragePort } from '../core/storage/storage-adapter'
import { parseLegacySpecDraft } from '../core/yellowtail-engine'
import { BrowserStorageAdapter } from './browser-storage-adapter'
import { DEFAULT_SPEC_STORAGE_KEY, SpecEditorSession } from './spec-editor-session'
import { newYtlDocument, prepareYtlDownload } from './ytl-file'

function createMockBrowserStorage(initial?: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial ?? {}))
  let readError: Error | null = null
  const setCalls: Array<{ key: string; value: string }> = []

  const port: BrowserStoragePort = {
    getItem(key: string): string | null {
      if (readError) {
        throw readError
      }
      return store.has(key) ? store.get(key)! : null
    },
    setItem(key: string, value: string): void {
      setCalls.push({ key, value })
      store.set(key, value)
    },
    removeItem(key: string): void {
      store.delete(key)
    },
  }

  return {
    port,
    getRaw: (key: string) => (store.has(key) ? store.get(key)! : null),
    setRaw: (key: string, value: string) => {
      store.set(key, value)
    },
    setReadError: (error: Error | null) => {
      readError = error
    },
    getSetCallCount: () => setCalls.length,
  }
}

describe('Acceptance (#50): 旧 .spec 下書きの読み取りに失敗したときに元データの上書きを防ぐ', () => {
  it('localStorage の取得自体が拒否されても、許可後に再試行できる', async () => {
    const storage = createMockBrowserStorage()
    let blocked = true
    const session = new SpecEditorSession(new BrowserStorageAdapter(() => {
      if (blocked) throw new Error('SecurityError')
      return storage.port
    }))
    expect((await session.load()).status).toBe('read-error')
    expect((await session.save()).ok).toBe(false)
    blocked = false
    expect((await session.retryLoad()).status).toBe('not-found')
    expect(session.getSnapshot().saveMessage).toBe('')
    expect(storage.getSetCallCount()).toBe(0)
  })

  it('Scenario: 旧 .spec 下書きの読み取りに失敗したときに元データの上書きを防ぐ', async () => {
    // Given テスト用ストレージの `yellowtail/current.spec` に `unreadable` がある
    const mockStorage = createMockBrowserStorage({
      [DEFAULT_SPEC_STORAGE_KEY]: 'unreadable',
    })
    const adapter = new BrowserStorageAdapter(mockStorage.port)
    const session = new SpecEditorSession(adapter, DEFAULT_SPEC_STORAGE_KEY)

    // When 起動後、復旧前に通常の保存を試す
    const loadResult = await session.load()
    const saveResult = await session.save()

    // Then 読み込みに失敗したことが表示され、元の文字列が保持される
    const snap = session.getSnapshot()
    expect(loadResult.ok).toBe(false)
    expect(snap.loadStatus).toBe('error')
    expect(snap.loadErrorMessage.length).toBeGreaterThan(0)
    expect(saveResult.ok).toBe(false)
    expect(snap.saveMessage.length).toBeGreaterThan(0)
    expect(mockStorage.getRaw(DEFAULT_SPEC_STORAGE_KEY)).toBe('unreadable')
    expect(mockStorage.getSetCallCount()).toBe(0)
  })

  it('見出しのみ、2列の表の |x|y|z|、途中の非表行、空の下書きでデータが欠落したまま保存されない', async () => {
    const cases: Array<{ label: string; raw: string; expectedStatus: 'empty' | 'invalid' | 'partial' }> = [
      {
        label: '見出しのみ',
        raw: '| a | b |\n| --- | --- |',
        expectedStatus: 'invalid',
      },
      {
        label: '2列の表の |x|y|z|（列数超過）',
        raw: '| a | b |\n| --- | --- |\n| x | y | z |',
        expectedStatus: 'partial',
      },
      {
        label: '途中の非表行',
        raw: '| a | b |\n| --- | --- |\n| 1 | 2 |\nnot a table line\n| 3 | 4 |',
        expectedStatus: 'partial',
      },
      {
        label: '登録済みの空文字列',
        raw: '',
        expectedStatus: 'empty',
      },
      {
        label: '登録済みの空白のみ',
        raw: '   \n  ',
        expectedStatus: 'empty',
      },
    ]

    for (const { raw, expectedStatus } of cases) {
      // Given
      const mockStorage = createMockBrowserStorage({
        [DEFAULT_SPEC_STORAGE_KEY]: raw,
      })
      const adapter = new BrowserStorageAdapter(mockStorage.port)
      const session = new SpecEditorSession(adapter, DEFAULT_SPEC_STORAGE_KEY)

      // When
      const loadResult = await session.load()
      const saveResult = await session.save()

      // Then
      const snap = session.getSnapshot()
      expect(loadResult.ok).toBe(false)
      expect(loadResult.status).toBe(expectedStatus)
      expect(snap.loadStatus).toBe('error')
      expect(snap.loadErrorMessage.length).toBeGreaterThan(0)
      expect(saveResult.ok).toBe(false)
      expect(mockStorage.getRaw(DEFAULT_SPEC_STORAGE_KEY)).toBe(raw)
      expect(mockStorage.getSetCallCount()).toBe(0)
    }
  })

  it('読み取り拒否でデータが欠落したまま保存されない', async () => {
    // Given ストレージの読み取りが拒否される
    const original = '| id | title |\n| --- | --- |\n| SPEC-1 | Protected |'
    const mockStorage = createMockBrowserStorage({
      [DEFAULT_SPEC_STORAGE_KEY]: original,
    })
    mockStorage.setReadError(new Error('Storage read denied'))
    const adapter = new BrowserStorageAdapter(mockStorage.port)
    const session = new SpecEditorSession(adapter, DEFAULT_SPEC_STORAGE_KEY)

    // When 起動して読み込みに失敗し、そのまま保存を試す
    const loadResult = await session.load()
    const saveResult = await session.save()

    // Then 読み込み失敗が表示され、元のデータが上書きされない
    const snap = session.getSnapshot()
    expect(loadResult.ok).toBe(false)
    expect(loadResult.status).toBe('read-error')
    expect(snap.loadStatus).toBe('error')
    expect(snap.loadErrorMessage).toContain('Storage read denied')
    expect(saveResult.ok).toBe(false)
    expect(mockStorage.getSetCallCount()).toBe(0)
    mockStorage.setReadError(null)
    expect(mockStorage.getRaw(DEFAULT_SPEC_STORAGE_KEY)).toBe(original)
  })

  it('未登録の場合は通常の初回起動ができ、保存もできる', async () => {
    // Given yellowtail/current.spec が未登録（null）
    const mockStorage = createMockBrowserStorage()
    const adapter = new BrowserStorageAdapter(mockStorage.port)
    const session = new SpecEditorSession(adapter, DEFAULT_SPEC_STORAGE_KEY)

    // When 起動後にセルを編集して保存する
    const loadResult = await session.load()
    expect(loadResult.ok).toBe(true)
    expect(loadResult.status).toBe('not-found')

    const afterLoad = session.getSnapshot()
    expect(afterLoad.loadStatus).toBe('ready')
    expect(afterLoad.loadErrorMessage).toBe('')
    expect(afterLoad.cellData.get(makeCellKey(0, 0))).toBe('TC-001')

    session.updateCellData((current) => {
      const next = new Map(current)
      next.set(makeCellKey(0, 0), 'TC-999')
      return next
    })
    const saveResult = await session.save()

    // Then 正常に保存される
    expect(saveResult.ok).toBe(true)
    expect(mockStorage.getSetCallCount()).toBe(1)
    expect(mockStorage.getRaw(DEFAULT_SPEC_STORAGE_KEY)).toContain('TC-999')
  })

  it('読取失敗の解消後は再試行して元の表を開ける', async () => {
    // Given 一時的な読み取り拒否の後で元の表が読めるようになる
    const original = '| id | title |\n| --- | --- |\n| SPEC-1 | Original Title |'
    const mockStorage = createMockBrowserStorage({
      [DEFAULT_SPEC_STORAGE_KEY]: original,
    })
    mockStorage.setReadError(new Error('Temporary read failure'))
    const adapter = new BrowserStorageAdapter(mockStorage.port)
    const session = new SpecEditorSession(adapter, DEFAULT_SPEC_STORAGE_KEY)

    // When 初期読み込みに失敗し、復旧前の保存は拒否され、障害解消後に再試行する
    const firstLoad = await session.load()
    expect(firstLoad.ok).toBe(false)
    const blockedSave = await session.save()
    expect(blockedSave.ok).toBe(false)
    expect(mockStorage.getSetCallCount()).toBe(0)

    mockStorage.setReadError(null)
    const retryResult = await session.retryLoad()

    // Then 元の表が開かれ、以降の保存も可能になる
    expect(retryResult.ok).toBe(true)
    expect(retryResult.status).toBe('ok')
    const snap = session.getSnapshot()
    expect(snap.loadStatus).toBe('ready')
    expect(snap.loadErrorMessage).toBe('')
    expect(snap.cellData.get(makeCellKey(0, 0))).toBe('SPEC-1')
    expect(snap.cellData.get(makeCellKey(0, 1))).toBe('Original Title')

    session.updateCellData((current) => {
      const next = new Map(current)
      next.set(makeCellKey(0, 1), 'Updated Title')
      return next
    })
    const saveAfterRecovery = await session.save()
    expect(saveAfterRecovery.ok).toBe(true)
    expect(mockStorage.getRaw(DEFAULT_SPEC_STORAGE_KEY)).toContain('Updated Title')
  })
})

describe('Acceptance (#78): 旧 .spec 下書きの `__proto__` 列を読み込みと再保存で失わない', () => {
  it('Scenario: 旧 .spec 下書きの `__proto__` 列を読み込みと再保存で失わない', async () => {
    // Given テスト用のブラウザー下書きに、見出し `|x|__proto__|`、区切り `|---|---|`、データ `|b|y|` の3行を保存する
    const initialDraft = '|x|__proto__|\n|---|---|\n|b|y|'
    const mockStorage = createMockBrowserStorage({
      [DEFAULT_SPEC_STORAGE_KEY]: initialDraft,
    })
    const adapter = new BrowserStorageAdapter(mockStorage.port)
    const session = new SpecEditorSession(adapter, DEFAULT_SPEC_STORAGE_KEY)

    // When 読み込み、YTL に出力し、下書きも再保存して開き直す
    const loadResult = await session.load()
    expect(loadResult.ok).toBe(true)
    expect(loadResult.status).toBe('ok')

    const loaded = session.getSnapshot()
    const ytlOutput = prepareYtlDownload({
      ...newYtlDocument(),
      cellData: session.getLatestCellData(),
    })
    const ytlCells = new Map(
      readYtlBytes(ytlOutput.bytes).sheet.elements.map((element) => [
        makeCellKey(element.placement.row, element.placement.column),
        element.value,
      ]),
    )

    const saveResult = await session.save()
    const savedRaw = mockStorage.getRaw(DEFAULT_SPEC_STORAGE_KEY)

    const reloadedSession = new SpecEditorSession(adapter, DEFAULT_SPEC_STORAGE_KEY)
    const reloadResult = await reloadedSession.load()
    const reloaded = reloadedSession.getSnapshot()

    // Then A1 と B1 は `b` と `y` を保持し、下書きには2列の見出しと値が残る
    expect(loaded.columnHeaders.slice(0, 2)).toEqual(['x', '__proto__'])
    expect(loaded.cellData.get(makeCellKey(0, 0))).toBe('b')
    expect(loaded.cellData.get(makeCellKey(0, 1))).toBe('y')

    expect(ytlCells.get(makeCellKey(0, 0))).toBe('b')
    expect(ytlCells.get(makeCellKey(0, 1))).toBe('y')
    expect(ytlCells.size).toBe(2)

    expect(saveResult.ok).toBe(true)
    expect(session.getSnapshot().saveStatus).toBe('saved')
    expect(savedRaw).not.toBeNull()

    const parsedSaved = parseLegacySpecDraft(savedRaw)
    expect(parsedSaved.status).toBe('ok')
    if (parsedSaved.status === 'ok') {
      expect(parsedSaved.headers.slice(0, 2)).toEqual(['x', '__proto__'])
      expect(Object.hasOwn(parsedSaved.rows[0], 'x')).toBe(true)
      expect(Object.hasOwn(parsedSaved.rows[0], '__proto__')).toBe(true)
      expect(parsedSaved.rows[0]['x']).toBe('b')
      expect(parsedSaved.rows[0]['__proto__']).toBe('y')
    }

    expect(reloadResult.ok).toBe(true)
    expect(reloaded.columnHeaders.slice(0, 2)).toEqual(['x', '__proto__'])
    expect(reloaded.cellData.get(makeCellKey(0, 0))).toBe('b')
    expect(reloaded.cellData.get(makeCellKey(0, 1))).toBe('y')
  })

  it('Scenario: Object.prototype 由来の見出しや col_2・数値見出しでも値と列順を保持する', async () => {
    // Given Object.prototype のプロパティ名や自動補完名・数値を含む見出しの下書きを保存する
    const initialDraft = [
      '| x | __proto__ | constructor | toString | col_2 | 0 |',
      '| --- | --- | --- | --- | --- | --- |',
      '| b | y | c | t | k | z |',
    ].join('\n')
    const mockStorage = createMockBrowserStorage({
      [DEFAULT_SPEC_STORAGE_KEY]: initialDraft,
    })
    const adapter = new BrowserStorageAdapter(mockStorage.port)
    const session = new SpecEditorSession(adapter, DEFAULT_SPEC_STORAGE_KEY)

    // When 読み込み、YTL 出力、再保存、再読込を行う
    expect((await session.load()).ok).toBe(true)
    const expectedHeaders = ['x', '__proto__', 'constructor', 'toString', 'col_2', '0']
    const expectedValues = ['b', 'y', 'c', 't', 'k', 'z']

    const ytlOutput = prepareYtlDownload({
      ...newYtlDocument(),
      cellData: session.getLatestCellData(),
    })
    const ytlCells = new Map(
      readYtlBytes(ytlOutput.bytes).sheet.elements.map((element) => [
        makeCellKey(element.placement.row, element.placement.column),
        element.value,
      ]),
    )

    expect((await session.save()).ok).toBe(true)

    const reloadedSession = new SpecEditorSession(adapter, DEFAULT_SPEC_STORAGE_KEY)
    expect((await reloadedSession.load()).ok).toBe(true)
    const reloaded = reloadedSession.getSnapshot()

    // Then すべての列の見出し順と座標ごとの値が一致する
    expect(session.getSnapshot().columnHeaders.slice(0, 6)).toEqual(expectedHeaders)
    expect(reloaded.columnHeaders.slice(0, 6)).toEqual(expectedHeaders)
    expectedValues.forEach((value, col) => {
      const key = makeCellKey(0, col)
      expect(session.getSnapshot().cellData.get(key)).toBe(value)
      expect(ytlCells.get(key)).toBe(value)
      expect(reloaded.cellData.get(key)).toBe(value)
    })
  })

  it('Scenario: 値の変換や位置ずれが起こる状態では上書き前に停止し保存成功と表示しない', async () => {
    const cases = [
      {
        label: '前後空白を含む値（再読込で trim される）',
        mutate: (session: SpecEditorSession) => {
          session.setCellData(new Map([[makeCellKey(0, 0), 'b'], [makeCellKey(0, 1), ' y ']]))
        },
      },
      {
        label: '空行を挟んだセル（再読込で行がずれる）',
        mutate: (session: SpecEditorSession) => {
          session.setCellData(
            new Map([
              [makeCellKey(0, 0), 'b'],
              [makeCellKey(0, 1), 'y'],
              [makeCellKey(2, 0), 'shifted'],
            ]),
          )
        },
      },
    ]

    for (const { mutate } of cases) {
      // Given 元の2列表がブラウザー下書きに保存されている
      const initialDraft = '|x|__proto__|\n|---|---|\n|b|y|'
      const mockStorage = createMockBrowserStorage({
        [DEFAULT_SPEC_STORAGE_KEY]: initialDraft,
      })
      const adapter = new BrowserStorageAdapter(mockStorage.port)
      const session = new SpecEditorSession(adapter, DEFAULT_SPEC_STORAGE_KEY)
      expect((await session.load()).ok).toBe(true)

      // When 旧 Markdown 表で可逆表現できない状態にして保存を試みる
      mutate(session)
      const saveResult = await session.save()
      const snap = session.getSnapshot()

      // Then 上書き前に停止し、保存成功と表示されず、元の下書きが保護される
      expect(saveResult.ok).toBe(false)
      expect(snap.saveStatus).toBe('error')
      expect(snap.saveMessage.length).toBeGreaterThan(0)
      expect(snap.saveMessage).not.toContain('保存しました')
      expect(mockStorage.getRaw(DEFAULT_SPEC_STORAGE_KEY)).toBe(initialDraft)
      expect(mockStorage.getSetCallCount()).toBe(0)
    }
  })
})
