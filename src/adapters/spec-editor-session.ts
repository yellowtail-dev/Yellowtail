import {
  GRID_EXPAND_COL_CHUNK,
  GRID_EXPAND_ROW_CHUNK,
  INITIAL_GRID_COLS,
  INITIAL_GRID_ROWS,
  cellMapToYellowtailRows,
  inferExtentsFromCellMap,
  padColumnHeaders,
  yellowtailRowsToCellMap,
} from '../core/cell-map'
import {
  COL_WIDTH_DEFAULT,
  ROW_HEIGHT_DEFAULT,
  applyHistoryEntry,
  diffCellMaps,
  diffSparseNumMaps,
  historyEntryIsEmpty,
  numMapPatchIsEmpty,
  patchIsEmpty,
  type EditorHistoryEntry,
  type GridLayoutSnapshot,
} from '../core/editor-history'
import type { StorageAdapter, StorageEnvironment } from '../core/storage/storage-adapter'
import type { RecoveryFailure } from './recovery-json'
import {
  parseLegacySpecDraft,
  parseMarkdownTableToJson,
  stringifyJsonToMarkdownTable,
  type YellowtailRow,
} from '../core/yellowtail-engine'

export const SAMPLE_SPEC_MARKDOWN = `
| id | feature | test_case | expected |
| --- | --- | --- | --- |
| TC-001 | Login | Valid credentials | User can sign in |
| TC-002 | Login | Invalid password | Error message is shown |
| TC-003 | Password Reset | Valid email | Reset mail is sent |
`.trim()

export const DEFAULT_SPEC_STORAGE_KEY = 'yellowtail/current.spec'

/**
 * undo / redo の最大段数。
 * パッチ方式ならこの程度まで余裕で伸ばせる（`editor-history.ts` 冒頭コメント参照）。
 */
const EDITOR_HISTORY_LIMIT = 100
const MAX_GRID_CELLS = 2_000_000

export type CellDataUpdateOptions = {
  minRows?: number
  minCols?: number
}

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error'
export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

export type LoadDraftOutcome = {
  ok: boolean
  status: 'ok' | 'not-found' | 'empty' | 'invalid' | 'partial' | 'read-error' | 'stale'
  reason?: string
}

export type SaveDraftOutcome = {
  ok: boolean
  reason?: string
  failure?: RecoveryFailure
}

export type SpecEditorSessionSnapshot = {
  editingYtl: boolean
  columnHeaders: string[]
  cellData: Map<string, string>
  colWidths: Map<number, number>
  rowHeights: Map<number, number>
  gridRowCount: number
  gridColCount: number
  rowsForExport: YellowtailRow[]
  canUndo: boolean
  canRedo: boolean
  historyLength: number
  loadStatus: LoadStatus
  loadErrorMessage: string
  saveStatus: SaveStatus
  saveMessage: string
  hasUnsavedChanges: boolean
  clipboardMessage: string
  storageEnvironment: StorageEnvironment
}

type EditorBaseline = {
  cellData: Map<string, string>
  colWidths: Map<number, number>
  rowHeights: Map<number, number>
  gridRowCount: number
  gridColCount: number
  columnHeaders: string[]
}

function createSampleBaseline(): EditorBaseline {
  const fallbackRows = parseMarkdownTableToJson(SAMPLE_SPEC_MARKDOWN)
  const headers = padColumnHeaders(Object.keys(fallbackRows[0] ?? {}), INITIAL_GRID_COLS)
  return {
    cellData: yellowtailRowsToCellMap(fallbackRows, headers),
    colWidths: new Map(),
    rowHeights: new Map(),
    gridRowCount: INITIAL_GRID_ROWS,
    gridColCount: INITIAL_GRID_COLS,
    columnHeaders: headers,
  }
}

function parseCellPlacement(key: string): { row: number; column: number } | undefined {
  const sep = key.indexOf('-')
  if (sep <= 0) return undefined
  const row = Number(key.slice(0, sep))
  const column = Number(key.slice(sep + 1))
  if (!Number.isInteger(row) || row < 0 || !Number.isInteger(column) || column < 0) {
    return undefined
  }
  return { row, column }
}

function verifyLegacyDraftRoundtrip(
  markdown: string,
  expectedCells: ReadonlyMap<string, string>,
  expectedHeaders: readonly string[],
): { reason: string; failure: RecoveryFailure } | null {
  const reparsed = parseLegacySpecDraft(markdown)
  if (reparsed.status !== 'ok') {
    return {
      reason:
        'ブラウザーの下書き形式では現在の表を正確に表現できないため、元データを保護するために保存を中止しました。.ytl をダウンロードしてください。',
      failure: { code: 'draft-roundtrip-mismatch' },
    }
  }

  if (
    reparsed.headers.length !== expectedHeaders.length ||
    reparsed.headers.some((header, index) => header !== expectedHeaders[index])
  ) {
    return {
      reason:
        'ブラウザーの下書き形式では列見出しを正確に保持できないため、元データを保護するために保存を中止しました。.ytl をダウンロードしてください。',
      failure: { code: 'draft-roundtrip-mismatch' },
    }
  }

  const reparsedCells = yellowtailRowsToCellMap(reparsed.rows, reparsed.headers)
  for (const [key, value] of expectedCells) {
    if (value === '') continue
    if ((reparsedCells.get(key) ?? '') !== value) {
      const placement = parseCellPlacement(key)
      return {
        reason:
          'ブラウザーの下書き形式ではセルの値または位置が変わってしまうため、元データを保護するために保存を中止しました。.ytl をダウンロードしてください。',
        failure: placement
          ? { code: 'draft-roundtrip-mismatch', placement }
          : { code: 'draft-roundtrip-mismatch' },
      }
    }
  }

  for (const [key, value] of reparsedCells) {
    if (value === '') continue
    if ((expectedCells.get(key) ?? '') !== value) {
      const placement = parseCellPlacement(key)
      return {
        reason:
          'ブラウザーの下書き形式ではセルの値または位置が変わってしまうため、元データを保護するために保存を中止しました。.ytl をダウンロードしてください。',
        failure: placement
          ? { code: 'draft-roundtrip-mismatch', placement }
          : { code: 'draft-roundtrip-mismatch' },
      }
    }
  }

  return null
}

function extractErrorMessage(error: unknown): string | null {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.trim()
  }
  if (typeof error === 'string' && error.trim().length > 0) {
    return error.trim()
  }
  if (
    error !== null &&
    typeof error === 'object' &&
    'message' in error &&
    typeof (error as { message: unknown }).message === 'string'
  ) {
    const trimmed = (error as { message: string }).message.trim()
    if (trimmed.length > 0) {
      return trimmed
    }
  }
  return null
}

/**
 * 保存先（StorageAdapter + storageKey）ごとの書き込み順序を直列化するキュー。
 * 先行保存が失敗しても後続保存が詰まらないように末尾のエラーは吸収する。
 */
const targetWriteTails = new WeakMap<StorageAdapter, Map<string, Promise<void>>>()

function getTargetWriteTail(adapter: StorageAdapter, key: string): Promise<void> | undefined {
  return targetWriteTails.get(adapter)?.get(key)
}

function enqueueTargetWrite(
  adapter: StorageAdapter,
  key: string,
  task: () => Promise<void>,
): Promise<void> {
  let keyMap = targetWriteTails.get(adapter)
  if (!keyMap) {
    keyMap = new Map<string, Promise<void>>()
    targetWriteTails.set(adapter, keyMap)
  }
  const previous = keyMap.get(key)
  const current = previous ? previous.then(task, task) : Promise.resolve().then(task)
  const settledTail = current.then(
    () => undefined,
    () => undefined,
  )
  keyMap.set(key, settledTail)
  void settledTail.then(() => {
    if (keyMap.get(key) === settledTail) {
      keyMap.delete(key)
    }
  })
  return current
}

export class SpecEditorSession {
  private storageAdapter: StorageAdapter
  private storageKey: string
  private baseline: EditorBaseline
  private editorPast: EditorHistoryEntry[] = []
  private editorFuture: EditorHistoryEntry[] = []
  private loadStatus: LoadStatus = 'idle'
  private loadErrorMessage = ''
  private saveStatus: SaveStatus = 'idle'
  private saveMessage = ''
  private cleanCellData: Map<string, string>
  private clipboardMessage = ''
  private documentId = 1
  private editingYtl = false
  private targetGeneration = 1
  private editGeneration = 0
  private latestLoadRequestId = 0
  private latestSaveRequestId = 0
  private listeners = new Set<() => void>()
  private snapshot: SpecEditorSessionSnapshot

  constructor(storageAdapter: StorageAdapter, storageKey = DEFAULT_SPEC_STORAGE_KEY) {
    this.storageAdapter = storageAdapter
    this.storageKey = storageKey
    this.baseline = createSampleBaseline()
    this.cleanCellData = this.baseline.cellData
    this.snapshot = this.buildSnapshot()
  }

  private hasUnsavedCellChanges(): boolean {
    const current = this.baseline.cellData
    const clean = this.cleanCellData
    if (current === clean) return false
    // 履歴やファイル出力と同じく、空文字とキーがないセルは同じ値として扱う。
    for (const [key, value] of current) {
      if (value !== (clean.get(key) ?? '')) return true
    }
    for (const [key, value] of clean) {
      if (value !== (current.get(key) ?? '')) return true
    }
    return false
  }

  private buildSnapshot(): SpecEditorSessionSnapshot {
    return {
      editingYtl: this.editingYtl,
      columnHeaders: this.baseline.columnHeaders,
      cellData: this.baseline.cellData,
      colWidths: this.baseline.colWidths,
      rowHeights: this.baseline.rowHeights,
      gridRowCount: this.baseline.gridRowCount,
      gridColCount: this.baseline.gridColCount,
      rowsForExport: this.editingYtl ? [] : cellMapToYellowtailRows(this.baseline.cellData, this.baseline.columnHeaders),
      canUndo: this.editorPast.length > 0,
      canRedo: this.editorFuture.length > 0,
      historyLength: this.editorPast.length,
      loadStatus: this.loadStatus,
      loadErrorMessage: this.loadErrorMessage,
      saveStatus: this.saveStatus,
      saveMessage: this.saveMessage,
      hasUnsavedChanges: this.hasUnsavedCellChanges(),
      clipboardMessage: this.clipboardMessage,
      storageEnvironment: this.storageAdapter.environment,
    }
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot()
    for (const listener of this.listeners) {
      listener()
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): SpecEditorSessionSnapshot => this.snapshot

  getDocumentId = (): number => this.documentId

  getLatestCellData = (): Map<string, string> => this.baseline.cellData

  private pushHistory(fragment: EditorHistoryEntry): void {
    if (historyEntryIsEmpty(fragment)) {
      return
    }
    this.editorPast = [...this.editorPast, fragment].slice(-EDITOR_HISTORY_LIMIT)
    this.editorFuture = []
  }

  private async readRawDraft(adapter: StorageAdapter, key: string): Promise<string | null> {
    if (typeof adapter.readDraft === 'function') {
      return await adapter.readDraft(key)
    }
    const text = await adapter.readText(key)
    return text === '' ? null : text
  }

  async load(): Promise<LoadDraftOutcome> {
    if (this.editingYtl) return { ok: false, status: 'stale' }
    const adapter = this.storageAdapter
    const key = this.storageKey
    const startTargetGen = this.targetGeneration
    const startEditGen = this.editGeneration
    const requestId = ++this.latestLoadRequestId

    this.loadStatus = 'loading'
    this.loadErrorMessage = ''
    this.emit()

    const pendingWrite = getTargetWriteTail(adapter, key)
    if (pendingWrite) {
      await pendingWrite
      if (this.targetGeneration !== startTargetGen || this.latestLoadRequestId !== requestId) {
        return { ok: false, status: 'stale' }
      }
    }

    let raw: string | null
    try {
      raw = await this.readRawDraft(adapter, key)
    } catch (error) {
      if (this.targetGeneration !== startTargetGen || this.latestLoadRequestId !== requestId) {
        return { ok: false, status: 'stale' }
      }
      const detail = extractErrorMessage(error)
      const reason = detail
        ? `下書きの読み込みに失敗しました: ${detail}`
        : '下書きの読み込みに失敗しました。'
      this.loadStatus = 'error'
      this.loadErrorMessage = reason
      this.saveMessage = reason
      this.emit()
      return { ok: false, status: 'read-error', reason }
    }

    if (this.targetGeneration !== startTargetGen || this.latestLoadRequestId !== requestId) {
      return { ok: false, status: 'stale' }
    }

    const parsed = parseLegacySpecDraft(raw)

    if (parsed.status === 'not-found') {
      this.loadStatus = 'ready'
      this.loadErrorMessage = ''
      this.saveStatus = 'idle'
      this.saveMessage = ''
      this.emit()
      return { ok: true, status: 'not-found' }
    }

    if (parsed.status !== 'ok') {
      this.loadStatus = 'error'
      this.loadErrorMessage = parsed.reason
      this.saveMessage = parsed.reason
      this.emit()
      return { ok: false, status: parsed.status, reason: parsed.reason }
    }

    // 読み込み中にユーザーが編集した場合は、遅い読み込み結果でセルや履歴を初期化しない。
    if (this.editGeneration !== startEditGen) {
      this.loadStatus = 'ready'
      this.loadErrorMessage = ''
      this.emit()
      return { ok: true, status: 'stale' }
    }

    const keys = parsed.headers
    const draftHeaders = padColumnHeaders(keys, keys.length)
    const draftCells = yellowtailRowsToCellMap(parsed.rows, draftHeaders)
    const ext = inferExtentsFromCellMap(draftCells)
    const colCount = Math.max(INITIAL_GRID_COLS, keys.length, ext.maxCol + 1)
    const rowCount = Math.max(INITIAL_GRID_ROWS, parsed.rows.length, ext.maxRow + 1)
    const padded = padColumnHeaders(keys, colCount)
    const nextCells = yellowtailRowsToCellMap(parsed.rows, padded)

    this.replaceDocument({
      cellData: nextCells,
      colWidths: new Map(),
      rowHeights: new Map(),
      gridRowCount: rowCount,
      gridColCount: colCount,
      columnHeaders: padded,
    })
    return { ok: true, status: 'ok' }
  }

  replaceWithYtl(cellData: Map<string, string>): void {
    const { maxRow, maxCol } = inferExtentsFromCellMap(cellData)
    const gridRowCount = Math.max(INITIAL_GRID_ROWS, maxRow + 1)
    const gridColCount = Math.max(INITIAL_GRID_COLS, maxCol + 1)
    // 現在のグリッドは矩形を展開する。描画できない場合は元の文書を保持する。
    if (gridRowCount * gridColCount > MAX_GRID_CELLS) {
      throw new RangeError('表の表示範囲が大きすぎます。行数と列数の積が200万以内の表を開いてください。')
    }
    this.editingYtl = true
    this.replaceDocument({
      cellData,
      gridColCount,
      gridRowCount,
      columnHeaders: padColumnHeaders([], gridColCount),
      colWidths: new Map(),
      rowHeights: new Map(),
    })
  }

  private replaceDocument(baseline: EditorBaseline): void {
    this.baseline = baseline
    this.targetGeneration += 1
    this.editorPast = []
    this.editorFuture = []
    this.documentId += 1
    this.editGeneration = 0
    this.cleanCellData = this.baseline.cellData
    this.saveStatus = 'idle'
    this.saveMessage = ''
    this.clipboardMessage = ''
    this.loadStatus = 'ready'
    this.loadErrorMessage = ''
    this.emit()
  }

  async retryLoad(): Promise<LoadDraftOutcome> {
    return this.load()
  }

  async switchTarget(
    storageAdapter: StorageAdapter,
    storageKey: string,
  ): Promise<LoadDraftOutcome> {
    this.storageAdapter = storageAdapter
    this.storageKey = storageKey
    this.editingYtl = false
    this.targetGeneration += 1
    this.documentId += 1
    this.editGeneration = 0
    this.latestSaveRequestId = 0
    this.baseline = createSampleBaseline()
    this.editorPast = []
    this.editorFuture = []
    this.cleanCellData = this.baseline.cellData
    this.saveStatus = 'idle'
    this.saveMessage = ''
    this.loadErrorMessage = ''
    this.clipboardMessage = ''
    return this.load()
  }

  async save(): Promise<SaveDraftOutcome> {
    if (this.editingYtl) return { ok: false, reason: 'YTLファイルはダウンロードしてください。' }
    if (this.loadStatus === 'error') {
      const reason =
        this.loadErrorMessage ||
        '下書きの読み込みに失敗しているため、元データを保護するために保存を中止しました。'
      this.saveStatus = 'error'
      this.saveMessage = reason
      this.emit()
      return { ok: false, reason }
    }

    if (this.loadStatus === 'loading' || this.loadStatus === 'idle') {
      const reason = '下書きの読み込み中のため保存できません。完了後に再度お試しください。'
      this.saveMessage = reason
      this.emit()
      return { ok: false, reason }
    }

    const savedCells = this.baseline.cellData
    // 旧 Markdown 下書きではセル内改行が空白になる。変換・上書き前に止める。
    for (const [key, value] of savedCells) {
      if (!/[\r\n]/.test(value)) continue
      const reason = 'ブラウザーの下書きにはセル内改行を保存できません。改行を残すには .ytl をダウンロードしてください。'
      this.saveStatus = 'error'
      this.saveMessage = reason
      this.emit()
      const [row, column] = key.split('-').map(Number)
      return { ok: false, reason, failure: { code: 'draft-multiline', placement: { row, column } } }
    }

    const headers = this.baseline.columnHeaders
    const rowsForExport = cellMapToYellowtailRows(savedCells, headers)
    const markdown = stringifyJsonToMarkdownTable(rowsForExport, headers)
    if (!markdown.trim()) {
      const reason = '保存対象のデータがありません。'
      this.saveMessage = reason
      this.emit()
      return { ok: false, reason }
    }

    const roundtripFailure = verifyLegacyDraftRoundtrip(markdown, savedCells, headers)
    if (roundtripFailure) {
      this.saveStatus = 'error'
      this.saveMessage = roundtripFailure.reason
      this.emit()
      return { ok: false, reason: roundtripFailure.reason, failure: roundtripFailure.failure }
    }

    const adapter = this.storageAdapter
    const key = this.storageKey
    const saveTargetGen = this.targetGeneration
    const saveEditGen = this.editGeneration
    const saveRequestId = ++this.latestSaveRequestId

    this.saveStatus = 'saving'
    this.saveMessage = ''
    this.emit()

    try {
      await enqueueTargetWrite(adapter, key, () => adapter.writeText(key, markdown))
    } catch (error) {
      const detail = extractErrorMessage(error)
      const reason = detail ? `保存に失敗しました: ${detail}` : '保存に失敗しました。'
      if (
        this.targetGeneration === saveTargetGen &&
        this.latestSaveRequestId === saveRequestId
      ) {
        this.saveStatus = 'error'
        this.saveMessage = reason
        this.emit()
      }
      return { ok: false, reason }
    }

    if (this.targetGeneration === saveTargetGen) {
      // 保存中に編集された場合も、書き込めたセル内容を基準にする。
      this.cleanCellData = savedCells
      if (this.editGeneration === saveEditGen && this.latestSaveRequestId === saveRequestId) {
        this.saveStatus = 'saved'
        this.saveMessage = `保存しました（${adapter.environment}）。`
      }
      this.emit()
    }
    return { ok: true }
  }

  updateCellData = (
    updater: (current: Map<string, string>) => Map<string, string>,
    options?: CellDataUpdateOptions,
  ): string | undefined => {
    const b = this.baseline
    const nextRows = Math.max(b.gridRowCount, options?.minRows ?? b.gridRowCount)
    const nextCols = Math.max(b.gridColCount, options?.minCols ?? b.gridColCount)
    if (nextRows * nextCols > MAX_GRID_CELLS) {
      return '貼り付け後の表の表示範囲が200万セルを超えます。貼り付ける位置や範囲を調整してください。'
    }

    const next = updater(b.cellData)
    if (next === b.cellData) {
      return
    }

    const cellPair = diffCellMaps(b.cellData, next)
    const cellsChanged = !patchIsEmpty(cellPair.undo)
    const sizeChanged = nextRows !== b.gridRowCount || nextCols !== b.gridColCount
    if (!cellsChanged && !sizeChanged) {
      return
    }

    const entry: EditorHistoryEntry = {}
    if (cellsChanged) {
      entry.cells = cellPair
    }

    let nextHeaders = b.columnHeaders
    if (sizeChanged) {
      nextHeaders = padColumnHeaders(b.columnHeaders, nextCols)
      entry.gridLayout = {
        undo: {
          displayRowCount: b.gridRowCount,
          displayColCount: b.gridColCount,
          columnHeaders: [...b.columnHeaders],
        },
        redo: {
          displayRowCount: nextRows,
          displayColCount: nextCols,
          columnHeaders: nextHeaders,
        },
      }
    }

    this.pushHistory(entry)
    this.baseline = {
      ...b,
      cellData: cellsChanged ? next : b.cellData,
      gridRowCount: nextRows,
      gridColCount: nextCols,
      columnHeaders: nextHeaders,
    }
    this.editGeneration += 1
    this.saveStatus = 'idle'
    if (this.loadStatus !== 'error') {
      this.saveMessage = ''
    }
    this.clipboardMessage = ''
    this.emit()
  }

  setCellData = (next: Map<string, string>): void => {
    this.updateCellData(() => next)
  }

  setColWidths = (next: Map<number, number>): void => {
    const b = this.baseline
    const pair = diffSparseNumMaps(b.colWidths, next, COL_WIDTH_DEFAULT)
    if (!numMapPatchIsEmpty(pair.undo)) {
      this.pushHistory({ colWidths: pair })
      this.editGeneration += 1
    }
    this.baseline = { ...b, colWidths: next }
    this.emit()
  }

  setRowHeight = (rowIndex: number, heightPx: number): void => {
    const b = this.baseline
    const prev = b.rowHeights
    const next = new Map(prev)
    if (heightPx === ROW_HEIGHT_DEFAULT) {
      next.delete(rowIndex)
    } else {
      next.set(rowIndex, heightPx)
    }
    const pair = diffSparseNumMaps(prev, next, ROW_HEIGHT_DEFAULT)
    if (numMapPatchIsEmpty(pair.undo)) {
      return
    }
    this.pushHistory({ rowHeights: pair })
    this.editGeneration += 1
    this.baseline = { ...b, rowHeights: next }
    this.saveStatus = 'idle'
    if (this.loadStatus !== 'error') {
      this.saveMessage = ''
    }
    this.emit()
  }

  private expandDisplaySize(minRows: number, minCols: number): void {
    const b = this.baseline
    const nextRows = Math.max(b.gridRowCount, minRows)
    const nextCols = Math.max(b.gridColCount, minCols)
    if (nextRows * nextCols > MAX_GRID_CELLS) {
      return
    }
    if (nextRows === b.gridRowCount && nextCols === b.gridColCount) {
      return
    }
    this.baseline = {
      ...b,
      gridRowCount: nextRows,
      gridColCount: nextCols,
      columnHeaders: padColumnHeaders(b.columnHeaders, nextCols),
    }
    this.emit()
  }

  expandNearRight = (): void => {
    const b = this.baseline
    const maxCols = Math.floor(MAX_GRID_CELLS / b.gridRowCount)
    this.expandDisplaySize(b.gridRowCount, Math.min(b.gridColCount + GRID_EXPAND_COL_CHUNK, maxCols))
  }

  expandNearBottom = (): void => {
    const b = this.baseline
    const maxRows = Math.floor(MAX_GRID_CELLS / b.gridColCount)
    this.expandDisplaySize(Math.min(b.gridRowCount + GRID_EXPAND_ROW_CHUNK, maxRows), b.gridColCount)
  }

  ensureDisplaySize = (minRows: number, minCols: number): string | undefined => {
    const b = this.baseline
    const nextRows = Math.max(b.gridRowCount, minRows)
    const nextCols = Math.max(b.gridColCount, minCols)
    if (nextRows * nextCols > MAX_GRID_CELLS) {
      return '貼り付け後の表の表示範囲が200万セルを超えます。貼り付ける位置や範囲を調整してください。'
    }
    if (nextRows === b.gridRowCount && nextCols === b.gridColCount) {
      return
    }
    const nextHeaders = padColumnHeaders(b.columnHeaders, nextCols)
    const undo: GridLayoutSnapshot = {
      displayRowCount: b.gridRowCount,
      displayColCount: b.gridColCount,
      columnHeaders: [...b.columnHeaders],
    }
    const redo: GridLayoutSnapshot = {
      displayRowCount: nextRows,
      displayColCount: nextCols,
      columnHeaders: nextHeaders,
    }
    this.pushHistory({ gridLayout: { undo, redo } })
    this.baseline = {
      ...b,
      gridRowCount: nextRows,
      gridColCount: nextCols,
      columnHeaders: nextHeaders,
    }
    this.editGeneration += 1
    this.emit()
  }

  private applyStep(entry: EditorHistoryEntry, direction: 'undo' | 'redo'): void {
    const b = this.baseline
    const result = applyHistoryEntry(entry, direction, {
      cellData: b.cellData,
      colWidths: b.colWidths,
      rowHeights: b.rowHeights,
      gridRowCount: b.gridRowCount,
      gridColCount: b.gridColCount,
      columnHeaders: b.columnHeaders,
    })
    let gridRowCount = b.gridRowCount
    let gridColCount = b.gridColCount
    let columnHeaders = [...b.columnHeaders]
    if (result.gridLayout) {
      if (direction === 'undo') {
        gridRowCount = result.gridLayout.displayRowCount
        gridColCount = result.gridLayout.displayColCount
        columnHeaders = [...result.gridLayout.columnHeaders]
      } else {
        const candidateRows = Math.max(b.gridRowCount, result.gridLayout.displayRowCount)
        const candidateCols = Math.max(b.gridColCount, result.gridLayout.displayColCount)
        if (candidateRows * candidateCols <= MAX_GRID_CELLS) {
          gridRowCount = candidateRows
          gridColCount = candidateCols
        } else {
          gridRowCount = result.gridLayout.displayRowCount
          gridColCount = result.gridLayout.displayColCount
        }
        columnHeaders = padColumnHeaders(result.gridLayout.columnHeaders, gridColCount)
      }
    }
    if (entry.cells) {
      const extents = inferExtentsFromCellMap(result.cellData)
      if (extents.maxRow + 1 > gridRowCount || extents.maxCol + 1 > gridColCount) {
        const neededRows = Math.max(gridRowCount, extents.maxRow + 1)
        const neededCols = Math.max(gridColCount, extents.maxCol + 1)
        if (neededRows * neededCols <= MAX_GRID_CELLS) {
          gridRowCount = neededRows
          gridColCount = neededCols
          columnHeaders = padColumnHeaders(columnHeaders, gridColCount)
        }
      }
    }
    this.baseline = {
      cellData: result.cellData,
      colWidths: result.colWidths,
      rowHeights: result.rowHeights,
      gridRowCount,
      gridColCount,
      columnHeaders,
    }
    this.editGeneration += 1
    this.saveStatus = 'idle'
    if (this.loadStatus !== 'error') {
      this.saveMessage = ''
    }
  }

  undo = (): void => {
    if (this.editorPast.length === 0) {
      return
    }
    const entry = this.editorPast[this.editorPast.length - 1]!
    this.editorPast = this.editorPast.slice(0, -1)
    this.applyStep(entry, 'undo')
    this.editorFuture = [...this.editorFuture, entry]
    this.emit()
  }

  redo = (): void => {
    if (this.editorFuture.length === 0) {
      return
    }
    const entry = this.editorFuture[this.editorFuture.length - 1]!
    this.editorFuture = this.editorFuture.slice(0, -1)
    this.applyStep(entry, 'redo')
    this.editorPast = [...this.editorPast, entry].slice(-EDITOR_HISTORY_LIMIT)
    this.emit()
  }

  setClipboardMessage = (message: string): void => {
    if (this.clipboardMessage === message) {
      return
    }
    this.clipboardMessage = message
    this.emit()
  }
}
