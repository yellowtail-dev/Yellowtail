import {
  makeCellKey,
  matrixToTsv,
  parseClipboardTsvToMatrix,
} from '../core/cell-map'

/** データ列・行は 0 起点（行番号「1〜」列・データ A 列は含まないインデックス）。 */
export type GridSelection =
  | { kind: 'cell'; row: number; col: number }
  | { kind: 'column'; col: number }
  | { kind: 'row'; row: number }
  /** 矩形選択。端点は未正規化でも可。 */
  | { kind: 'range'; row0: number; col0: number; row1: number; col1: number }

export type SelectionBounds = {
  row0: number
  col0: number
  row1: number
  col1: number
}

export type ClipboardPort = {
  writeText?: (text: string) => Promise<void>
  readText?: () => Promise<string>
}

export type ClipboardActionResult = {
  ok: boolean
  reason?: string
}

export type CellDataUpdateOptions = {
  minRows?: number
  minCols?: number
}

export type ClipboardActionContext = {
  getCellData: () => Map<string, string>
  getDocumentId: () => string | number
  getEditingCell?: () => { row: number; col: number } | null
  applyCellDataUpdate: (
    updater: (current: Map<string, string>) => Map<string, string>,
    options?: CellDataUpdateOptions,
  ) => string | void
  ensureDisplaySize?: (minRows: number, minCols: number) => string | void
  onMessage?: (message: string) => void
  clipboard?: ClipboardPort | null
}

export type ClipboardKeyDownInput = {
  key: string
  mode: 'ACTIVE' | 'EDIT'
  ctrlOrMeta: boolean
  rowIdx: number
  colFromArgs: number | null
  selection: GridSelection | null
  dragSelection?: GridSelection | null
  displayRowCount: number
  displayColCount: number
  preventGridDefault: () => void
}

export function selectionToBounds(
  sel: GridSelection,
  displayRows: number,
  displayCols: number,
): SelectionBounds {
  switch (sel.kind) {
    case 'cell':
      return { row0: sel.row, col0: sel.col, row1: sel.row, col1: sel.col }
    case 'column':
      return {
        row0: 0,
        col0: sel.col,
        row1: Math.max(0, displayRows - 1),
        col1: sel.col,
      }
    case 'row':
      return {
        row0: sel.row,
        col0: 0,
        row1: sel.row,
        col1: Math.max(0, displayCols - 1),
      }
    case 'range':
      return {
        row0: Math.min(sel.row0, sel.row1),
        col0: Math.min(sel.col0, sel.col1),
        row1: Math.max(sel.row0, sel.row1),
        col1: Math.max(sel.col0, sel.col1),
      }
  }
}

export function boundsToTsv(data: Map<string, string>, b: SelectionBounds): string {
  const rows: string[][] = []
  for (let r = b.row0; r <= b.row1; r += 1) {
    const line: string[] = []
    for (let c = b.col0; c <= b.col1; c += 1) {
      line.push(data.get(makeCellKey(r, c)) ?? '')
    }
    rows.push(line)
  }
  return matrixToTsv(rows)
}

export function clearBoundsInMap(next: Map<string, string>, b: SelectionBounds): void {
  for (let r = b.row0; r <= b.row1; r += 1) {
    for (let c = b.col0; c <= b.col1; c += 1) {
      next.delete(makeCellKey(r, c))
    }
  }
}

export function resolveCopyBounds(
  selection: GridSelection | null,
  rowIdx: number,
  colFromArgs: number | null,
  displayRowCount: number,
  displayColCount: number,
): SelectionBounds | null {
  if (selection !== null) {
    return selectionToBounds(selection, displayRowCount, displayColCount)
  }
  if (colFromArgs === null) {
    return null
  }
  return { row0: rowIdx, col0: colFromArgs, row1: rowIdx, col1: colFromArgs }
}

function isValidCellIndex(index: number): boolean {
  return Number.isSafeInteger(index) && index >= 0
}

function normalizePasteAnchor(row: number, col: number): { row: number; col: number } | null {
  return isValidCellIndex(row) && isValidCellIndex(col) ? { row, col } : null
}

export function resolvePasteAnchor(
  selection: GridSelection | null,
  rowIdx: number,
  colFromArgs: number | null,
): { row: number; col: number } | null {
  if (!selection || selection.kind === 'cell') {
    if (colFromArgs === null) {
      return null
    }
    if (selection && (!isValidCellIndex(selection.row) || !isValidCellIndex(selection.col))) {
      return null
    }
    return normalizePasteAnchor(rowIdx, colFromArgs)
  }
  if (selection.kind === 'column') {
    return normalizePasteAnchor(rowIdx, selection.col)
  }
  if (selection.kind === 'row') {
    // 行選択時フォーカスは行番号列にあり colFromArgs は null。以前触った列の ref を使うと常に横ずれする。
    // データ列にフォーカスがあるときは単一セル選択に降りるため、ここでは「行頭（0 列）」を既定にする。
    return normalizePasteAnchor(selection.row, colFromArgs ?? 0)
  }
  if (selection.kind === 'range') {
    return normalizePasteAnchor(
      Math.min(selection.row0, selection.row1),
      Math.min(selection.col0, selection.col1),
    )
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

export function formatClipboardFailureReason(
  operation: 'copy' | 'cut' | 'paste',
  error?: unknown,
): string {
  const label =
    operation === 'copy' ? 'コピー' : operation === 'cut' ? '切り取り' : '貼り付け'
  if (error === undefined) {
    return `${label}に失敗しました: クリップボード API に未対応です。`
  }
  const detail = extractErrorMessage(error)
  if (detail) {
    return `${label}に失敗しました: ${detail}`
  }
  return `${label}に失敗しました: クリップボード操作が拒否されました。`
}

export async function performCopy(
  bounds: SelectionBounds,
  ctx: ClipboardActionContext,
): Promise<ClipboardActionResult> {
  const startDocId = ctx.getDocumentId()
  const tsv = boundsToTsv(ctx.getCellData(), bounds)
  const writeText = ctx.clipboard?.writeText
  if (typeof writeText !== 'function') {
    const reason = formatClipboardFailureReason('copy')
    ctx.onMessage?.(reason)
    return { ok: false, reason }
  }

  try {
    await writeText.call(ctx.clipboard, tsv)
  } catch (error) {
    const reason = formatClipboardFailureReason('copy', error)
    if (ctx.getDocumentId() === startDocId) {
      ctx.onMessage?.(reason)
    }
    return { ok: false, reason }
  }

  if (ctx.getDocumentId() === startDocId) {
    ctx.onMessage?.('')
  }
  return { ok: true }
}

export async function performCut(
  bounds: SelectionBounds,
  ctx: ClipboardActionContext,
): Promise<ClipboardActionResult> {
  const startDocId = ctx.getDocumentId()
  const startData = ctx.getCellData()
  const tsv = boundsToTsv(startData, bounds)

  const expectedValues = new Map<string, string>()
  let hasNonEmptyTarget = false
  for (let r = bounds.row0; r <= bounds.row1; r += 1) {
    for (let c = bounds.col0; c <= bounds.col1; c += 1) {
      const key = makeCellKey(r, c)
      const val = startData.get(key) ?? ''
      expectedValues.set(key, val)
      if (val !== '') {
        hasNonEmptyTarget = true
      }
    }
  }

  const writeText = ctx.clipboard?.writeText
  if (typeof writeText !== 'function') {
    const reason = formatClipboardFailureReason('cut')
    ctx.onMessage?.(reason)
    return { ok: false, reason }
  }

  try {
    await writeText.call(ctx.clipboard, tsv)
  } catch (error) {
    const reason = formatClipboardFailureReason('cut', error)
    if (ctx.getDocumentId() === startDocId) {
      ctx.onMessage?.(reason)
    }
    return { ok: false, reason }
  }

  if (ctx.getDocumentId() !== startDocId) {
    return { ok: true }
  }

  if (hasNonEmptyTarget) {
    ctx.applyCellDataUpdate((current) => {
      if (ctx.getDocumentId() !== startDocId) {
        return current
      }
      const editing = ctx.getEditingCell?.()
      if (
        editing &&
        editing.row >= bounds.row0 &&
        editing.row <= bounds.row1 &&
        editing.col >= bounds.col0 &&
        editing.col <= bounds.col1
      ) {
        return current
      }
      for (const [key, expected] of expectedValues) {
        if ((current.get(key) ?? '') !== expected) {
          return current
        }
      }
      const next = new Map(current)
      clearBoundsInMap(next, bounds)
      return next
    })
  }

  if (ctx.getDocumentId() === startDocId) {
    ctx.onMessage?.('')
  }
  return { ok: true }
}

export async function performPaste(
  anchor: { row: number; col: number },
  ctx: ClipboardActionContext,
): Promise<ClipboardActionResult> {
  if (!isValidCellIndex(anchor.row) || !isValidCellIndex(anchor.col)) {
    return { ok: false, reason: '貼り付け先の座標が無効です。' }
  }
  const startDocId = ctx.getDocumentId()
  const readText = ctx.clipboard?.readText
  if (typeof readText !== 'function') {
    const reason = formatClipboardFailureReason('paste')
    ctx.onMessage?.(reason)
    return { ok: false, reason }
  }

  let text: string
  try {
    text = await readText.call(ctx.clipboard)
  } catch (error) {
    const reason = formatClipboardFailureReason('paste', error)
    if (ctx.getDocumentId() === startDocId) {
      ctx.onMessage?.(reason)
    }
    return { ok: false, reason }
  }

  if (ctx.getDocumentId() !== startDocId) {
    return { ok: true }
  }

  const matrix = parseClipboardTsvToMatrix(text)
  const pasteRows = matrix.length
  let pasteCols = 0
  for (const row of matrix) {
    pasteCols = Math.max(pasteCols, row.length)
  }
  if (pasteCols === 0) {
    pasteCols = 1
  }

  const needRows = anchor.row + pasteRows
  const needCols = anchor.col + pasteCols
  const reason = ctx.applyCellDataUpdate(
    (current) => {
      if (ctx.getDocumentId() !== startDocId) {
        return current
      }
      const next = new Map(current)
      for (let dr = 0; dr < pasteRows; dr += 1) {
        const line = matrix[dr]
        for (let dc = 0; dc < pasteCols; dc += 1) {
          const v = line[dc] ?? ''
          const r = anchor.row + dr
          const c = anchor.col + dc
          const k = makeCellKey(r, c)
          if (v === '') {
            next.delete(k)
          } else {
            next.set(k, v)
          }
        }
      }
      return next
    },
    { minRows: needRows, minCols: needCols },
  )
  if (reason) {
    if (ctx.getDocumentId() === startDocId) {
      ctx.onMessage?.(reason)
    }
    return { ok: false, reason }
  }

  if (ctx.getDocumentId() === startDocId) {
    ctx.onMessage?.('')
  }
  return { ok: true }
}

export function handleGridClipboardKeyDown(
  input: ClipboardKeyDownInput,
  ctx: ClipboardActionContext,
): Promise<ClipboardActionResult> | null {
  if (!input.ctrlOrMeta) {
    return null
  }
  const ch = input.key.toLowerCase()
  if (ch !== 'c' && ch !== 'v' && ch !== 'x') {
    return null
  }
  if (input.mode !== 'ACTIVE') {
    return null
  }

  const effectiveSelection = input.dragSelection ?? input.selection

  if (ch === 'c' || ch === 'x') {
    const b = resolveCopyBounds(
      effectiveSelection,
      input.rowIdx,
      input.colFromArgs,
      input.displayRowCount,
      input.displayColCount,
    )
    if (!b) {
      return null
    }
    input.preventGridDefault()
    return ch === 'x' ? performCut(b, ctx) : performCopy(b, ctx)
  }

  const anchor = resolvePasteAnchor(effectiveSelection, input.rowIdx, input.colFromArgs)
  if (!anchor) {
    return null
  }
  input.preventGridDefault()
  return performPaste(anchor, ctx)
}
