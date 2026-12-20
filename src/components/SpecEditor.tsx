import { useUnsavedWarning } from './use-unsaved-warning'
import {
  type PointerEvent as ReactPointerEvent,
  type UIEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  DataGrid,
  type CellKeyDownArgs,
  type CellKeyboardEvent,
  type CellMouseArgs,
  type CellMouseEvent,
  type Column,
  type ColumnWidths,
  type DataGridHandle,
  type PositionChangeArgs,
  type RenderCellContentProps,
  type RenderEditCellContentProps,
  type RenderHeaderCellContentProps,
  type RowsChangeData,
} from 'react-data-grid'
import './SpecEditor.css'
import { applyEditedColumnChanges, editCellText } from './cell-edit'
import {
  beginRowResizeDrag,
  finishRowResizeDrag,
  updateRowResizeDrag,
  type RowResizeDrag,
} from './row-resize'
import { multilineRowHeights } from './cell-height'
import {
  DEFAULT_HEIGHT,
  DEFAULT_WIDTH,
  GRID_EXPAND_EDGE_PX,
  GRID_ROW_HEADER_COL_KEY,
  MIN_ROW_HEIGHT,
} from '../core/cell-map'
import {
  ROW_NUMBER_KEY,
  buildGridColumnSpecs,
  buildGridRows,
  buildRdgColumnWidths,
  columnWidthsToColWidths,
  parseGridColumnIndex,
  type GridRow,
} from './spec-editor-columns'
import {
  handleGridClipboardKeyDown,
  performPaste,
  resolvePasteAnchor,
  type CellDataUpdateOptions,
  type ClipboardPort,
  type GridSelection,
} from './spec-editor-clipboard'

import { boundsContain } from './spec-editor-range'
import { useSpecEditorRange } from './use-spec-editor-range'

export type { GridSelection }

type SpecEditorProps = {
  columnHeaders?: string[]
  data: Map<string, string>
  displayRowCount: number
  displayColCount: number
  colWidths: Map<number, number>
  rowHeights: Map<number, number>
  documentId?: string | number
  getDocumentId?: () => string | number
  clipboard?: ClipboardPort | null
  getLatestCellData?: () => Map<string, string>
  onCellDataChange?: (next: Map<string, string>) => void
  onCellDataUpdate?: (
    updater: (current: Map<string, string>) => Map<string, string>,
    options?: CellDataUpdateOptions,
  ) => string | void
  onClipboardMessage?: (message: string) => void
  onColWidthsChange?: (next: Map<number, number>) => void
  onExpandNearBottom?: () => void
  onExpandNearRight?: () => void
  /** 貼り付けで必要ならグリッド表示サイズを拡張（行・列の最小件数）。 */
  onEnsureDisplaySize?: (minRows: number, minCols: number) => string | void
  onRowHeightChange?: (rowIndex: number, heightPx: number) => void
  /** セル編集以外（ACTIVE）で Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y */
  undoRedo?: {
    canUndo: boolean
    canRedo: boolean
    undo: () => void
    redo: () => void
  }
}

type EditingHeight = { row: number; height: number }

function EditingArea({ rawValue, row, col, onEditingHeight, registerEditingCell, ...props }: React.ComponentProps<'textarea'> & {
  rawValue: string
  row: number
  col: number | null
  onEditingHeight: (value: EditingHeight | null) => void
  registerEditingCell: (cell: { row: number; col: number }) => () => void
}) {
  const [initial] = useState(rawValue)
  useUnsavedWarning(rawValue !== initial)
  useLayoutEffect(() => {
    if (col === null) return
    return registerEditingCell({ row, col })
  }, [row, col, registerEditingCell])
  // 確定前は表示だけを広げる。キャンセルやセル移動時には手動の行高を残す。
  const lines = rawValue.split(/\r\n?|\n/).length
  useLayoutEffect(() => {
    if (lines < 2) return
    onEditingHeight({ row, height: lines * DEFAULT_HEIGHT })
    return () => onEditingHeight(null)
  }, [lines, row, onEditingHeight])
  return <textarea {...props} />
}

function focusEditor(editor: HTMLTextAreaElement | null) {
  editor?.focus()
  editor?.select()
}

function getRowKey(row: GridRow) {
  return row.__rowNumber
}

/** @deprecated 互換用。`GridSelection` のセル選択と同じ形。 */
export type SelectedCellCoords = { row: number; col: number }

const GRID_EXPAND_SCROLL_THROTTLE_MS = 280

export function SpecEditor({
  data,
  displayRowCount,
  displayColCount,
  colWidths,
  rowHeights,
  documentId = 0,
  getDocumentId,
  clipboard,
  getLatestCellData,
  onCellDataChange,
  onCellDataUpdate,
  onClipboardMessage,
  onColWidthsChange,
  onExpandNearBottom,
  onExpandNearRight,
  onEnsureDisplaySize,
  onRowHeightChange,
  undoRedo,
}: SpecEditorProps) {
  const visibleColCount = Math.max(0, Math.floor(displayColCount))
  const columnSpecs = useMemo(() => buildGridColumnSpecs(visibleColCount), [visibleColCount])

  const [selection, setSelection] = useState<GridSelection | null>(null)
  const [isEditing, setIsEditing] = useState(false)
  const [editingHeight, setEditingHeight] = useState<EditingHeight | null>(null)
  const [rowResizePreview, setRowResizePreview] = useState<{ rowIdx: number; height: number } | null>(null)
  const [localClipboardMessage, setLocalClipboardMessage] = useState('')

  const gridRef = useRef<DataGridHandle>(null)
  const latestDataRef = useRef(data)
  const latestDocumentIdRef = useRef<string | number>(documentId)
  const editingCellRef = useRef<{ row: number; col: number } | null>(null)
  /** 列見出し（A〜）クリック直後の `setActivePosition` で単一セル扱いに上書きされないようにする */
  const columnHeaderSelectRef = useRef<number | null>(null)
  const expandThrottleRef = useRef({ bottom: 0, right: 0 })

  const registerEditingCell = useCallback((cell: { row: number; col: number }) => {
    editingCellRef.current = cell
    return () => {
      if (editingCellRef.current === cell) {
        editingCellRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    latestDataRef.current = data
  }, [data])

  useEffect(() => {
    latestDocumentIdRef.current = documentId
  }, [documentId])

  const applyCellDataUpdate = useCallback(
    (
      updater: (current: Map<string, string>) => Map<string, string>,
      options?: CellDataUpdateOptions,
    ): string | void => {
      if (onCellDataUpdate) {
        return onCellDataUpdate(updater, options)
      }
      const current = getLatestCellData ? getLatestCellData() : latestDataRef.current
      const next = updater(current)
      if (next === current) {
        return
      }
      if (options && (options.minRows !== undefined || options.minCols !== undefined)) {
        const reason = onEnsureDisplaySize?.(options.minRows ?? 0, options.minCols ?? 0)
        if (reason) {
          return reason
        }
      }
      latestDataRef.current = next
      onCellDataChange?.(next)
    },
    [getLatestCellData, onCellDataChange, onCellDataUpdate, onEnsureDisplaySize],
  )

  const { activeSelection, dragSelection, rangeBounds, movePreview, dragHandlers } = useSpecEditorRange({
    selection,
    rows: displayRowCount,
    cols: visibleColCount,
    getDocumentId: () => (getDocumentId ? getDocumentId() : latestDocumentIdRef.current),
    getCellData: () => (getLatestCellData ? getLatestCellData() : latestDataRef.current),
    applyCellDataUpdate,
    onSelectRange: (range) => {
      columnHeaderSelectRef.current = null
      setSelection(range)
    },
    onMoveRange: (next) => {
      columnHeaderSelectRef.current = null
      gridRef.current?.setActivePosition({ rowIdx: next.row0, idx: next.col0 + 1 }, { shouldFocus: true })
      setSelection({ kind: 'range', ...next })
    },
  })

  const reportClipboardMessage = useCallback(
    (message: string) => {
      if (onClipboardMessage) {
        onClipboardMessage(message)
        return
      }
      setLocalClipboardMessage(message)
    },
    [onClipboardMessage],
  )

  const handleGridScroll = useCallback(
    (event: UIEvent<HTMLDivElement>) => {
      const el = event.currentTarget
      const { scrollLeft, scrollTop, clientWidth, clientHeight, scrollWidth, scrollHeight } = el
      const edge = GRID_EXPAND_EDGE_PX
      const now = performance.now()

      if (
        scrollWidth - clientWidth > 2 &&
        scrollLeft + clientWidth >= scrollWidth - edge &&
        now - expandThrottleRef.current.right >= GRID_EXPAND_SCROLL_THROTTLE_MS
      ) {
        expandThrottleRef.current.right = now
        onExpandNearRight?.()
      }

      if (
        scrollHeight - clientHeight > 2 &&
        scrollTop + clientHeight >= scrollHeight - edge &&
        now - expandThrottleRef.current.bottom >= GRID_EXPAND_SCROLL_THROTTLE_MS
      ) {
        expandThrottleRef.current.bottom = now
        onExpandNearBottom?.()
      }
    },
    [onExpandNearBottom, onExpandNearRight],
  )

  const contentHeights = useMemo(() => multilineRowHeights(data), [data])
  const displayHeight = useCallback((rowIdx: number) => Math.max(
    rowHeights.get(rowIdx) ?? DEFAULT_HEIGHT,
    contentHeights.get(rowIdx) ?? MIN_ROW_HEIGHT,
  ), [rowHeights, contentHeights])

  const rowResizeDragRef = useRef<RowResizeDrag | null>(null)

  const handleRowResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, rowIdx: number) => {
      if (event.button !== 0 || !event.isPrimary) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      const startH = displayHeight(rowIdx)
      const minH = Math.max(MIN_ROW_HEIGHT, contentHeights.get(rowIdx) ?? MIN_ROW_HEIGHT)
      const docId = getDocumentId ? getDocumentId() : latestDocumentIdRef.current
      rowResizeDragRef.current = beginRowResizeDrag(event.pointerId, rowIdx, event.clientY, startH, docId, minH)
      setRowResizePreview({ rowIdx, height: startH })
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        /* ignore synthetic pointer capture failure */
      }
    },
    [contentHeights, displayHeight, getDocumentId],
  )

  const handleRowResizePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const d = rowResizeDragRef.current
      if (!d || d.pointerId !== event.pointerId) {
        return
      }
      const nextDrag = updateRowResizeDrag(d, event.clientY)
      rowResizeDragRef.current = nextDrag
      setRowResizePreview((prev) =>
        prev && prev.rowIdx === nextDrag.rowIdx && prev.height === nextDrag.currentH
          ? prev
          : { rowIdx: nextDrag.rowIdx, height: nextDrag.currentH },
      )
    },
    [],
  )

  const handleRowResizePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const d = rowResizeDragRef.current
      if (!d || d.pointerId !== event.pointerId) {
        return
      }
      rowResizeDragRef.current = null
      setRowResizePreview(null)
      try {
        event.currentTarget.releasePointerCapture(event.pointerId)
      } catch {
        /* already released */
      }
      const currentDocId = getDocumentId ? getDocumentId() : latestDocumentIdRef.current
      if (onRowHeightChange) {
        finishRowResizeDrag(d, event.clientY, currentDocId, onRowHeightChange)
      }
    },
    [getDocumentId, onRowHeightChange],
  )

  const cancelRowResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const d = rowResizeDragRef.current
    if (!d || d.pointerId !== event.pointerId) {
      return
    }
    rowResizeDragRef.current = null
    setRowResizePreview(null)
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      /* already released */
    }
  }, [])

  const rdgColumnWidths = useMemo(
    () => buildRdgColumnWidths(colWidths, visibleColCount),
    [colWidths, visibleColCount],
  )

  const handleColumnWidthsChange = useCallback(
    (next: ColumnWidths) => {
      const extracted = columnWidthsToColWidths(next, visibleColCount)
      const merged = new Map(colWidths)
      extracted.forEach((w, k) => merged.set(k, w))
      onColWidthsChange?.(merged)
    },
    [colWidths, visibleColCount, onColWidthsChange],
  )

  const dataColumnIndex = useCallback(
    (columnKey: string | unknown): number | null => {
      const key = String(columnKey)
      if (key === ROW_NUMBER_KEY) {
        return null
      }
      return parseGridColumnIndex(key, visibleColCount)
    },
    [visibleColCount],
  )

  const handleActivePositionChange = useCallback(
    (args: PositionChangeArgs<GridRow>) => {
      const { rowIdx, column } = args
      const pendingCol = columnHeaderSelectRef.current
      columnHeaderSelectRef.current = null
      if (rowIdx < 0 || !column) {
        setSelection(null)
        setIsEditing(false)
        return
      }
      const dataCol = dataColumnIndex(column.key)
      if (column.key === ROW_NUMBER_KEY) {
        setSelection({ kind: 'row', row: rowIdx })
        setIsEditing(false)
        return
      }
      if (dataCol === null) {
        setSelection(null)
        setIsEditing(false)
        return
      }
      if (pendingCol !== null && rowIdx === 0 && dataCol === pendingCol) {
        setSelection({ kind: 'column', col: pendingCol })
        setIsEditing(false)
        return
      }
      setSelection({ kind: 'cell', row: rowIdx, col: dataCol })
      setIsEditing(false)
    },
    [dataColumnIndex],
  )

  const wrapRenderEditCell = useCallback((props: RenderEditCellContentProps<GridRow>) => {
    const { row, column, onRowChange, onClose, rowIdx } = props
    const original = Object.hasOwn(row, column.key) ? String(row[column.key] ?? '') : ''
    const value = original.replace(/\r\n?/g, '\n')
    function update(input: HTMLTextAreaElement) {
      onRowChange({ ...row, [column.key]: editCellText(original, input.value, input.selectionStart) })
    }
    return <EditingArea
      rawValue={original}
      row={rowIdx}
      col={dataColumnIndex(column.key)}
      onEditingHeight={setEditingHeight}
      registerEditingCell={registerEditingCell}
      aria-label="セルの編集"
      className="spec-cell-editor"
      ref={focusEditor}
      rows={1}
      value={value}
      // setRangeText 直後に Backspace で元の値に戻す操作も拾う。
      onInput={event => update(event.currentTarget)}
      onBlur={() => {
        setIsEditing(false)
        onClose(true, false)
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          event.stopPropagation()
          return
        }
        if (event.key === 'Escape') setIsEditing(false)
        if (event.key !== 'Enter') return
        event.stopPropagation()
        event.preventDefault()
        if (event.altKey) {
          const input = event.currentTarget
          input.setRangeText('\n', input.selectionStart, input.selectionEnd, 'end')
          update(input)
          return
        }
        setIsEditing(false)
        const nextRow = rowIdx + (event.shiftKey ? -1 : 1)
        if (nextRow < 0 || nextRow >= displayRowCount) onClose(true)
        else gridRef.current?.setActivePosition({ idx: column.idx, rowIdx: nextRow }, { shouldFocus: true })
      }}
    />
  }, [dataColumnIndex, displayRowCount, registerEditingCell])

  const columns = useMemo<Column<GridRow>[]>(() => {
    const cellDivStyle = (colIndex: number) => {
      const w = colWidths.get(colIndex) ?? DEFAULT_WIDTH
      return {
        width: w,
        height: '100%' as const,
        boxSizing: 'border-box' as const,
        overflow: 'hidden' as const,
        whiteSpace: 'pre' as const,
        lineHeight: '20px',
        display: 'flex' as const,
        alignItems: 'center' as const,
      }
    }

    const rowNumberColumn: Column<GridRow> = {
      key: ROW_NUMBER_KEY,
      name: '#',
      width: colWidths.get(GRID_ROW_HEADER_COL_KEY) ?? DEFAULT_WIDTH,
      editable: false,
      resizable: true,
      frozen: true,
      renderCell: ({ row }: RenderCellContentProps<GridRow>) => {
        const rowIdx = Number(row.__rowNumber) - 1
        const w = colWidths.get(GRID_ROW_HEADER_COL_KEY) ?? DEFAULT_WIDTH
        const rowSel = activeSelection?.kind === 'row' && activeSelection.row === rowIdx
        return (
          <div
            style={{
              position: 'relative',
              width: w,
              height: '100%',
              boxSizing: 'border-box',
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
              ...(rowSel
                ? {
                    backgroundColor:
                      'color-mix(in srgb, var(--rdg-selection-color, hsl(207 100% 50%)) 18%, transparent)',
                  }
                : {}),
            }}
            data-spec-selected={rowSel ? 'true' : undefined}
            data-spec-row-header-selected={rowSel ? 'true' : undefined}
          >
            <div
              style={{
                flex: 1,
                display: 'flex',
                alignItems: 'center',
                overflow: 'hidden',
                minHeight: 0,
              }}
            >
              {row.__rowNumber}
            </div>
            <div
              className="spec-row-resize-handle"
              role="separator"
              aria-orientation="horizontal"
              aria-label={`行 ${row.__rowNumber} の高さを変更`}
              onPointerDown={(e) => handleRowResizePointerDown(e, rowIdx)}
              onPointerMove={handleRowResizePointerMove}
              onPointerUp={handleRowResizePointerUp}
              onPointerCancel={cancelRowResize}
              onLostPointerCapture={cancelRowResize}
            />
          </div>
        )
      },
    }

    const editableColumns = columnSpecs.map(({ index, key: colKey, label }) => {
      return {
        key: colKey,
        name: label,
        editable: true,
        editorOptions: { closeOnExternalRowChange: false },
        cellClass: 'spec-range-cell',
        resizable: true,
        width: colWidths.get(index) ?? DEFAULT_WIDTH,
        renderHeaderCell: (headerProps: RenderHeaderCellContentProps<GridRow>) => (
          <div
            tabIndex={headerProps.tabIndex}
            className="spec-column-header-label"
            onClick={(e) => {
              if ((e.target as HTMLElement).closest?.('[class*="rdg-resize-handle"]')) {
                return
              }
              e.preventDefault()
              e.stopPropagation()
              columnHeaderSelectRef.current = index
              setIsEditing(false)
              setSelection({ kind: 'column', col: index })
              queueMicrotask(() => {
                if (columnHeaderSelectRef.current !== index) {
                  return
                }
                try {
                  gridRef.current?.setActivePosition({ rowIdx: 0, idx: index + 1 }, { shouldFocus: true })
                } finally {
                  if (columnHeaderSelectRef.current === index) {
                    columnHeaderSelectRef.current = null
                  }
                }
              })
            }}
          >
            {label}
          </div>
        ),
        renderEditCell: wrapRenderEditCell,
        renderCell: ({ row, rowIdx }: RenderCellContentProps<GridRow>) => {
          const cellSel = activeSelection?.kind === 'cell' && activeSelection.row === rowIdx && activeSelection.col === index
          const colSel = activeSelection?.kind === 'column' && activeSelection.col === index
          const rowSel = activeSelection?.kind === 'row' && activeSelection.row === rowIdx
          const range = rangeBounds && boundsContain(rangeBounds, rowIdx, index) ? rangeBounds : null
          const preview = movePreview && boundsContain(movePreview, rowIdx, index)
          const highlighted = rangeBounds ? range !== null : cellSel || colSel || rowSel
          const editingHere = isEditing && cellSel
          const rawValue = Object.hasOwn(row, colKey) ? row[colKey] : ''
          return (
            <div
              style={{
                ...cellDivStyle(index),
                ...(highlighted
                  ? {
                      backgroundColor:
                        'color-mix(in srgb, var(--rdg-selection-color, hsl(207 100% 50%)) 18%, transparent)',
                    }
                  : {}),
              }}
              data-spec-grid-row={rowIdx}
              data-spec-grid-col={index}
              data-spec-selected={highlighted ? 'true' : undefined}
              data-spec-col-selected={colSel ? 'true' : undefined}
              data-spec-row-selected={rowSel ? 'true' : undefined}
              data-spec-editing={editingHere ? 'true' : undefined}
            >
              {String(rawValue ?? '').replace(/\r(?!\n)/g, '\n')}
              {range?.row0 === rowIdx && <span data-spec-range-edge="top" />}
              {range?.row1 === rowIdx && <span data-spec-range-edge="bottom" />}
              {range?.col0 === index && <span data-spec-range-edge="left" />}
              {range?.col1 === index && <span data-spec-range-edge="right" />}
              {preview && <span data-spec-move-preview="true" />}
            </div>
          )
        },
      }
    })

    return [rowNumberColumn, ...editableColumns]
  }, [
    columnSpecs,
    colWidths,
    handleRowResizePointerDown,
    handleRowResizePointerMove,
    handleRowResizePointerUp,
    cancelRowResize,
    wrapRenderEditCell,
    activeSelection,
    isEditing,
    rangeBounds,
    movePreview,
  ])

  const gridRows = useMemo<GridRow[]>(
    () => buildGridRows(data, displayRowCount, visibleColCount),
    [data, displayRowCount, visibleColCount],
  )

  const handleRowsChange = (
    nextRows: GridRow[],
    { indexes, column }: RowsChangeData<GridRow>,
  ) => {
    const col = dataColumnIndex(column.key)
    if (col === null) {
      return
    }
    applyCellDataUpdate((current) =>
      applyEditedColumnChanges(current, nextRows, indexes, column.key, col),
    )
  }

  const rowHeightForRow = (row: GridRow) => {
    const rowIdx = Number(row.__rowNumber) - 1
    if (!Number.isInteger(rowIdx) || rowIdx < 0) {
      return DEFAULT_HEIGHT
    }
    const baseHeight =
      rowResizePreview?.rowIdx === rowIdx
        ? Math.max(rowResizePreview.height, contentHeights.get(rowIdx) ?? MIN_ROW_HEIGHT)
        : displayHeight(rowIdx)
    return Math.max(baseHeight, editingHeight?.row === rowIdx ? editingHeight.height : 0)
  }

  const handleCellClick = (args: CellMouseArgs<GridRow>, event: CellMouseEvent) => {
    if (event.detail >= 2) {
      return
    }
    columnHeaderSelectRef.current = null
    args.setActivePosition()
    const col = dataColumnIndex(args.column.key)
    setSelection(col === null ? { kind: 'row', row: args.rowIdx } : { kind: 'cell', row: args.rowIdx, col })
    setIsEditing(false)
  }

  const handleCellDoubleClick = (args: CellMouseArgs<GridRow>, event: CellMouseEvent) => {
    if (args.column.key === ROW_NUMBER_KEY) {
      event.preventGridDefault()
      return
    }
    event.preventGridDefault()
    args.setActivePosition({ enableEditor: true })
    setIsEditing(true)
  }

  const lastCopy = useRef<string | null>(null)
  const writing = useRef(false)
  const clipboardContext = useCallback((port: ClipboardPort | null | undefined) => ({
    getCellData: () => (getLatestCellData ? getLatestCellData() : latestDataRef.current),
    getDocumentId: () => (getDocumentId ? getDocumentId() : latestDocumentIdRef.current),
    getEditingCell: () => editingCellRef.current,
    applyCellDataUpdate,
    onMessage: reportClipboardMessage,
    clipboard: port,
  }), [getLatestCellData, getDocumentId, applyCellDataUpdate, reportClipboardMessage])

  function handlePaste(event: React.ClipboardEvent<HTMLDivElement>) {
    if (clipboard !== undefined || !activeSelection || event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement) return
    const anchor = resolvePasteAnchor(activeSelection, activeSelection.kind === 'cell' ? activeSelection.row : 0,
      activeSelection.kind === 'cell' ? activeSelection.col : null)
    if (!anchor) return
    if (event.target instanceof Element && event.target.closest('[role="columnheader"]')) return
    event.preventDefault()
    if (writing.current) {
      reportClipboardMessage('クリップボードへの書き込み中です。完了後にもう一度貼り付けてください。')
      return
    }
    if (!event.clipboardData.types.includes('text/plain')) {
      reportClipboardMessage('貼り付け可能なテキストがありません。')
      return
    }
    // 標準の貼り付けイベントで渡されたデータだけを使用し、別途読み取り権限を求めない。
    const text = event.clipboardData.getData('text/plain')
    const copied = lastCopy.current
    // OSが行末だけを変換したときは同じ表からコピーした元の改行を維持する。
    const raw = copied !== null && copied.replace(/\r\n?/g, '\n') === text.replace(/\r\n?/g, '\n')
      ? copied : text
    if (raw !== copied) lastCopy.current = null
    void performPaste(anchor, clipboardContext({ readText: async () => raw }))
  }

  const handleCellKeyDown = useCallback(
    (args: CellKeyDownArgs<GridRow>, event: CellKeyboardEvent) => {
      const isMod = event.ctrlKey || event.metaKey
      if (!isMod) {
        return
      }
      const key = event.key.toLowerCase()

      if (args.mode === 'ACTIVE' && undoRedo) {
        if (key === 'z' && !event.shiftKey && undoRedo.canUndo) {
          event.preventGridDefault()
          event.preventDefault()
          undoRedo.undo()
          return
        }
        if (((key === 'z' && event.shiftKey) || key === 'y') && undoRedo.canRedo) {
          event.preventGridDefault()
          event.preventDefault()
          undoRedo.redo()
          return
        }
      }

      if (args.mode !== 'ACTIVE' || !['c', 'x', 'v'].includes(key)) return
      if (clipboard === undefined && key === 'v') {
        event.preventGridDefault()
        return
      }

      const port = clipboard !== undefined ? clipboard : {
        writeText: async (text: string) => {
          if (writing.current) throw new Error('クリップボードへの書き込み中です。')
          writing.current = true
          try {
            await navigator.clipboard.writeText(text)
            lastCopy.current = text
          } finally {
            writing.current = false
          }
        },
      }
      void handleGridClipboardKeyDown(
        {
          key,
          mode: args.mode,
          ctrlOrMeta: isMod,
          rowIdx: args.rowIdx,
          colFromArgs: args.column ? dataColumnIndex(args.column.key) : null,
          selection,
          dragSelection,
          displayRowCount,
          displayColCount,
          preventGridDefault: () => {
            event.preventGridDefault()
            event.preventDefault()
          },
        },
        clipboardContext(port),
      )
    },
    [clipboard, clipboardContext, dataColumnIndex, displayColCount, displayRowCount, dragSelection, selection, undoRedo],
  )

  if (visibleColCount === 0) {
    return <p>No table data found.</p>
  }

  return (
    <div className="spec-editor-viewport" onPasteCapture={handlePaste} {...dragHandlers}>
      {!onClipboardMessage && localClipboardMessage ? (
        <p role="alert">{localClipboardMessage}</p>
      ) : null}
      <DataGrid
        ref={gridRef}
        columns={columns}
        rows={gridRows}
        getRowKey={getRowKey}
        columnWidths={rdgColumnWidths}
        onColumnWidthsChange={handleColumnWidthsChange}
        rowHeight={rowHeightForRow}
        headerRowHeight={DEFAULT_HEIGHT}
        onRowsChange={handleRowsChange}
        onActivePositionChange={handleActivePositionChange}
        onCellClick={handleCellClick}
        onCellDoubleClick={handleCellDoubleClick}
        onCellKeyDown={handleCellKeyDown}
        onScroll={handleGridScroll}
        enableVirtualization
        className="fill-grid"
        style={{ width: '100%', height: '100%', maxWidth: '100%', boxSizing: 'border-box' }}
      />
    </div>
  )
}
