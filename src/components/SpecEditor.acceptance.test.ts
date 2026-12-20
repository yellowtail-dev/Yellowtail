import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  CalculatedColumn,
  CellKeyDownArgs,
  CellKeyboardEvent,
  CellMouseArgs,
  CellMouseEvent,
  Column,
  DataGridHandle,
  PositionChangeArgs,
  RenderCellContentProps,
  RenderEditCellContentProps,
  RenderHeaderCellContentProps,
  RowsChangeData,
  SetActivePositionOptions,
} from 'react-data-grid'
import { DEFAULT_HEIGHT, makeCellKey } from '../core/cell-map'
import type { GridRow } from './spec-editor-columns'

type HookRuntime = {
  slots: unknown[]
  setters: Array<((next: unknown) => void) | undefined>
  cursor: number
  pendingEffects: Array<() => void>
  cleanups: Array<(() => void) | undefined>
}

const runtime: HookRuntime = vi.hoisted(() => ({
  slots: [],
  setters: [],
  cursor: 0,
  pendingEffects: [],
  cleanups: [],
}))

function depsChanged(prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined): boolean {
  if (!prev || !next || prev.length !== next.length) return true
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true
  }
  return false
}

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react')
  return {
    ...actual,
    useState<T>(initial: T | (() => T)) {
      const idx = runtime.cursor
      runtime.cursor += 1
      if (!(idx in runtime.slots)) {
        runtime.slots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial
      }
      if (!runtime.setters[idx]) {
        runtime.setters[idx] = (next: unknown) => {
          const current = runtime.slots[idx] as T
          runtime.slots[idx] = typeof next === 'function' ? (next as (prev: T) => T)(current) : next
        }
      }
      return [runtime.slots[idx] as T, runtime.setters[idx] as (next: T | ((prev: T) => T)) => void] as const
    },
    useRef<T>(initial: T) {
      const idx = runtime.cursor
      runtime.cursor += 1
      if (!(idx in runtime.slots)) {
        runtime.slots[idx] = { current: initial }
      }
      return runtime.slots[idx] as { current: T }
    },
    useMemo<T>(factory: () => T, deps?: readonly unknown[]) {
      const idx = runtime.cursor
      runtime.cursor += 1
      const prev = runtime.slots[idx] as { value: T; deps?: readonly unknown[] } | undefined
      if (!prev || depsChanged(prev.deps, deps)) {
        const value = factory()
        runtime.slots[idx] = { value, deps }
        return value
      }
      return prev.value
    },
    useCallback<T extends (...args: never[]) => unknown>(fn: T, deps: readonly unknown[]) {
      const idx = runtime.cursor
      runtime.cursor += 1
      const prev = runtime.slots[idx] as { value: T; deps?: readonly unknown[] } | undefined
      if (!prev || depsChanged(prev.deps, deps)) {
        runtime.slots[idx] = { value: fn, deps }
        return fn
      }
      return prev.value
    },
    useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
      const idx = runtime.cursor
      runtime.cursor += 1
      const prev = runtime.slots[idx] as { deps?: readonly unknown[] } | undefined
      if (!prev || depsChanged(prev.deps, deps)) {
        runtime.slots[idx] = { deps }
        runtime.pendingEffects.push(() => {
          runtime.cleanups[idx]?.()
          const cleanup = effect()
          runtime.cleanups[idx] = typeof cleanup === 'function' ? cleanup : undefined
        })
      }
    },
    useLayoutEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
      const idx = runtime.cursor
      runtime.cursor += 1
      const prev = runtime.slots[idx] as { deps?: readonly unknown[] } | undefined
      if (!prev || depsChanged(prev.deps, deps)) {
        runtime.slots[idx] = { deps }
        runtime.pendingEffects.push(() => {
          runtime.cleanups[idx]?.()
          const cleanup = effect()
          runtime.cleanups[idx] = typeof cleanup === 'function' ? cleanup : undefined
        })
      }
    },
  }
})

import { SpecEditor } from './SpecEditor'

type ReactElementLike = {
  type?: unknown
  props: Record<string, unknown>
}

type CapturedDataGridProps = {
  ref: { current: DataGridHandle | null }
  columns: Column<GridRow>[]
  rows: GridRow[]
  getRowKey: (row: GridRow) => string
  rowHeight: (row: GridRow) => number
  onRowsChange: (rows: GridRow[], data: RowsChangeData<GridRow>) => void
  onActivePositionChange: (args: PositionChangeArgs<GridRow>) => void
  onCellClick: (args: CellMouseArgs<GridRow>, event: CellMouseEvent) => void
  onCellDoubleClick: (args: CellMouseArgs<GridRow>, event: CellMouseEvent) => void
  onCellKeyDown: (args: CellKeyDownArgs<GridRow>, event: CellKeyboardEvent) => void
}

type ActivePositionState = {
  rowIdx: number
  idx: number
  mode: 'ACTIVE' | 'EDIT'
  row?: GridRow
}

type HarnessOptions = {
  clipboard?: 'mock' | 'none'
  undoRedo?: {
    canUndo: boolean
    canRedo: boolean
    undo: () => void
    redo: () => void
  }
}

function createCellMouseEvent(detail = 1): CellMouseEvent {
  let gridDefaultPrevented = false
  return {
    detail,
    preventGridDefault: () => {
      gridDefaultPrevented = true
    },
    isGridDefaultPrevented: () => gridDefaultPrevented,
  } as unknown as CellMouseEvent
}

function createCellKeyboardEvent(init: {
  key: string
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
}): { event: CellKeyboardEvent; isDefaultPrevented: () => boolean } {
  let gridDefaultPrevented = false
  let defaultPrevented = false
  const event = {
    key: init.key,
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    shiftKey: init.shiftKey ?? false,
    preventDefault: () => {
      defaultPrevented = true
    },
    preventGridDefault: () => {
      gridDefaultPrevented = true
    },
    isGridDefaultPrevented: () => gridDefaultPrevented,
  } as unknown as CellKeyboardEvent
  return { event, isDefaultPrevented: () => defaultPrevented }
}

function resetHooks() {
  for (const cleanup of runtime.cleanups) {
    cleanup?.()
  }
  runtime.slots = []
  runtime.setters = []
  runtime.cursor = 0
  runtime.pendingEffects = []
  runtime.cleanups = []
}

function createSpecEditorHarness(
  initialCells: Array<[number, number, string]>,
  displayRowCount = 3,
  displayColCount = 2,
  options?: HarnessOptions,
) {
  resetHooks()

  let cellData = new Map<string, string>()
  for (const [r, c, v] of initialCells) {
    if (v !== '') {
      cellData.set(makeCellKey(r, c), v)
    }
  }
  const clipboardWrites: string[] = []
  const colWidths = new Map<number, number>()
  const rowHeights = new Map<number, number>()

  let activePosition: ActivePositionState | null = null
  const activePositionCalls: Array<{ position: { rowIdx: number; idx: number }; options?: SetActivePositionOptions }> = []
  let latestGridProps!: CapturedDataGridProps
  let editorSlotStart: number | null = null
  let latestTextareaEl: ReactElementLike | null = null

  function cleanupEditorSlots() {
    if (editorSlotStart === null) return
    for (let i = editorSlotStart; i < runtime.cleanups.length; i += 1) {
      runtime.cleanups[i]?.()
    }
    runtime.slots.length = editorSlotStart
    runtime.setters.length = editorSlotStart
    runtime.cleanups.length = editorSlotStart
    editorSlotStart = null
    latestTextareaEl = null
  }

  function render() {
    runtime.cursor = 0
    const root = SpecEditor({
      data: cellData,
      displayRowCount,
      displayColCount,
      colWidths,
      rowHeights,
      getLatestCellData: () => cellData,
      onCellDataChange: (next) => {
        cellData = next
      },
      clipboard:
        options?.clipboard === 'none'
          ? undefined
          : {
              writeText: async (text) => {
                clipboardWrites.push(text)
              },
            },
      undoRedo: options?.undoRedo,
    }) as unknown as ReactElementLike

    const specEditorSlotCount = runtime.cursor
    const children = root.props.children as unknown[]
    const gridEl = children[1] as ReactElementLike
    latestGridProps = gridEl.props as unknown as CapturedDataGridProps

    latestGridProps.ref.current = {
      element: null,
      scrollToCell: () => {},
      setActivePosition: (position, setOptions) => {
        activePositionCalls.push({
          position: { rowIdx: position.rowIdx, idx: position.idx },
          options: setOptions,
        })
        if (
          position.rowIdx < -1 ||
          position.rowIdx >= latestGridProps.rows.length ||
          position.idx < 0 ||
          position.idx >= latestGridProps.columns.length
        ) {
          return
        }
        // react-data-grid@7.0.0-beta.64 commits active editor changes before switching position.
        if (activePosition?.mode === 'EDIT' && activePosition.row !== undefined) {
          const prevRow = latestGridProps.rows[activePosition.rowIdx]
          if (prevRow && activePosition.row !== prevRow) {
            const prevColumn = {
              ...latestGridProps.columns[activePosition.idx]!,
              idx: activePosition.idx,
            } as CalculatedColumn<GridRow>
            const updatedRows = latestGridProps.rows.with(activePosition.rowIdx, activePosition.row)
            latestGridProps.onRowsChange(updatedRows, {
              indexes: [activePosition.rowIdx],
              column: prevColumn,
            })
          }
        }

        // react-data-grid@7.0.0-beta.64 omits onActivePositionChange when position is unchanged.
        const samePosition =
          activePosition !== null &&
          activePosition.rowIdx === position.rowIdx &&
          activePosition.idx === position.idx
        const column = latestGridProps.columns[position.idx]!
        const isEditable =
          position.rowIdx >= 0 && column.renderEditCell != null && column.editable !== false

        if (setOptions?.enableEditor && isEditable) {
          const row = latestGridProps.rows[position.rowIdx]!
          activePosition = { rowIdx: position.rowIdx, idx: position.idx, mode: 'EDIT', row }
        } else if (!samePosition) {
          activePosition = { rowIdx: position.rowIdx, idx: position.idx, mode: 'ACTIVE' }
        }

        if (!samePosition) {
          const row = position.rowIdx >= 0 ? latestGridProps.rows[position.rowIdx] : undefined
          latestGridProps.onActivePositionChange({
            rowIdx: position.rowIdx,
            row,
            column: { ...column, idx: position.idx } as CalculatedColumn<GridRow>,
          })
        }
      },
    }

    if (activePosition?.mode === 'EDIT' && activePosition.row !== undefined) {
      const editPos = activePosition
      const editColumn = {
        ...latestGridProps.columns[editPos.idx]!,
        idx: editPos.idx,
      } as CalculatedColumn<GridRow>
      if (editorSlotStart === null) {
        editorSlotStart = specEditorSlotCount
      }
      const editEl = editColumn.renderEditCell!({
        column: editColumn,
        row: editPos.row,
        rowIdx: editPos.rowIdx,
        onRowChange: (nextRow, commitChanges = false) => {
          if (commitChanges) {
            const updatedRows = latestGridProps.rows.with(editPos.rowIdx, nextRow)
            latestGridProps.onRowsChange(updatedRows, {
              indexes: [editPos.rowIdx],
              column: editColumn,
            })
            activePosition = { rowIdx: editPos.rowIdx, idx: editPos.idx, mode: 'ACTIVE' }
          } else if (activePosition?.mode === 'EDIT') {
            activePosition = { ...activePosition, row: nextRow }
          }
        },
        onClose: (commitChanges = false) => {
          if (commitChanges && activePosition?.mode === 'EDIT' && activePosition.row !== undefined) {
            const updatedRows = latestGridProps.rows.with(editPos.rowIdx, activePosition.row)
            latestGridProps.onRowsChange(updatedRows, {
              indexes: [editPos.rowIdx],
              column: editColumn,
            })
          }
          activePosition = { rowIdx: editPos.rowIdx, idx: editPos.idx, mode: 'ACTIVE' }
        },
      } as RenderEditCellContentProps<GridRow>) as unknown as {
        type: (props: Record<string, unknown>) => ReactElementLike
        props: Record<string, unknown>
      }
      latestTextareaEl = editEl.type(editEl.props)
    } else {
      cleanupEditorSlots()
    }

    const effects = runtime.pendingEffects.splice(0)
    for (const run of effects) {
      run()
    }
  }

  render()

  function flushMicrotasks() {
    return new Promise<void>((resolve) => {
      queueMicrotask(() => {
        render()
        resolve()
      })
    })
  }

  function clickCell(row: number, col: number) {
    const idx = col + 1
    latestGridProps.ref.current?.setActivePosition({ rowIdx: row, idx })
    render()
    const column = { ...latestGridProps.columns[idx]!, idx } as CellMouseArgs<GridRow>['column']
    latestGridProps.onCellClick(
      {
        rowIdx: row,
        row: latestGridProps.rows[row]!,
        column,
        setActivePosition: (setOptions) => {
          latestGridProps.ref.current?.setActivePosition({ rowIdx: row, idx }, setOptions)
        },
      },
      createCellMouseEvent(1),
    )
    render()
  }

  function clickRowHeader(row: number) {
    const idx = 0
    latestGridProps.ref.current?.setActivePosition({ rowIdx: row, idx })
    render()
    const column = { ...latestGridProps.columns[idx]!, idx } as CellMouseArgs<GridRow>['column']
    latestGridProps.onCellClick(
      {
        rowIdx: row,
        row: latestGridProps.rows[row]!,
        column,
        setActivePosition: (setOptions) => {
          latestGridProps.ref.current?.setActivePosition({ rowIdx: row, idx }, setOptions)
        },
      },
      createCellMouseEvent(1),
    )
    render()
  }

  function doubleClickCell(row: number, col: number) {
    const idx = col + 1
    latestGridProps.ref.current?.setActivePosition({ rowIdx: row, idx })
    render()
    const column = { ...latestGridProps.columns[idx]!, idx } as CellMouseArgs<GridRow>['column']
    const mouseEvent = createCellMouseEvent(2)
    latestGridProps.onCellDoubleClick(
      {
        rowIdx: row,
        row: latestGridProps.rows[row]!,
        column,
        setActivePosition: (setOptions) => {
          latestGridProps.ref.current?.setActivePosition({ rowIdx: row, idx }, setOptions)
        },
      },
      mouseEvent,
    )
    if (!mouseEvent.isGridDefaultPrevented()) {
      latestGridProps.ref.current?.setActivePosition({ rowIdx: row, idx }, { enableEditor: true })
    }
    render()
    render()
    return mouseEvent
  }

  function doubleClickRowHeader(row: number) {
    const idx = 0
    latestGridProps.ref.current?.setActivePosition({ rowIdx: row, idx })
    render()
    const column = { ...latestGridProps.columns[idx]!, idx } as CellMouseArgs<GridRow>['column']
    const mouseEvent = createCellMouseEvent(2)
    latestGridProps.onCellDoubleClick(
      {
        rowIdx: row,
        row: latestGridProps.rows[row]!,
        column,
        setActivePosition: (setOptions) => {
          latestGridProps.ref.current?.setActivePosition({ rowIdx: row, idx }, setOptions)
        },
      },
      mouseEvent,
    )
    if (!mouseEvent.isGridDefaultPrevented()) {
      latestGridProps.ref.current?.setActivePosition({ rowIdx: row, idx }, { enableEditor: true })
    }
    render()
    return mouseEvent
  }

  function triggerColumnHeaderClick(col: number, options: { withMouseDown?: boolean } = {}) {
    const idx = col + 1
    if (options.withMouseDown !== false) {
      // HeaderCell.onMouseDown in react-data-grid sets active position to header rowIdx = -1 before click.
      latestGridProps.ref.current?.setActivePosition({ rowIdx: -1, idx })
      render()
    }
    const column = { ...latestGridProps.columns[idx]!, idx } as RenderHeaderCellContentProps<GridRow>['column']
    const headerEl = latestGridProps.columns[idx]!.renderHeaderCell!({
      column,
      sortDirection: undefined,
      priority: undefined,
      tabIndex: -1,
    }) as unknown as ReactElementLike
    const onClick = headerEl.props.onClick as (event: {
      target: { closest?: (selector: string) => Element | null }
      preventDefault: () => void
      stopPropagation: () => void
    }) => void
    onClick({
      target: { closest: () => null },
      preventDefault: () => {},
      stopPropagation: () => {},
    })
    render()
  }

  async function clickColumnHeader(col: number, options: { withMouseDown?: boolean } = {}) {
    triggerColumnHeaderClick(col, options)
    await flushMicrotasks()
  }

  function pressArrow(direction: 'ArrowDown' | 'ArrowUp' | 'ArrowLeft' | 'ArrowRight') {
    if (!activePosition) {
      throw new Error('No active position')
    }
    const delta =
      direction === 'ArrowDown'
        ? { row: 1, col: 0 }
        : direction === 'ArrowUp'
          ? { row: -1, col: 0 }
          : direction === 'ArrowLeft'
            ? { row: 0, col: -1 }
            : { row: 0, col: 1 }
    latestGridProps.ref.current?.setActivePosition(
      {
        rowIdx: activePosition.rowIdx + delta.row,
        idx: activePosition.idx + delta.col,
      },
      { shouldFocus: true },
    )
    render()
  }

  function dispatchCellKeyDown(init: {
    key: string
    ctrlKey?: boolean
    metaKey?: boolean
    shiftKey?: boolean
    mode?: 'ACTIVE' | 'EDIT'
    columnUndefined?: boolean
  }) {
    if (!activePosition || activePosition.rowIdx < 0) {
      throw new Error('Keydown requires an active data cell')
    }
    const mode = init.mode ?? activePosition.mode
    const column = init.columnUndefined
      ? undefined
      : ({
          ...latestGridProps.columns[activePosition.idx]!,
          idx: activePosition.idx,
        } as CalculatedColumn<GridRow>)
    const { event, isDefaultPrevented } = createCellKeyboardEvent(init)
    if (mode === 'EDIT') {
      latestGridProps.onCellKeyDown(
        {
          mode: 'EDIT',
          rowIdx: activePosition.rowIdx,
          row: activePosition.row ?? latestGridProps.rows[activePosition.rowIdx]!,
          column: column!,
          navigate: () => {},
          onClose: (commitChanges = false) => {
            if (commitChanges && activePosition?.mode === 'EDIT' && activePosition.row !== undefined) {
              const updatedRows = latestGridProps.rows.with(activePosition.rowIdx, activePosition.row)
              latestGridProps.onRowsChange(updatedRows, {
                indexes: [activePosition.rowIdx],
                column: column!,
              })
            }
            if (activePosition) {
              activePosition = { rowIdx: activePosition.rowIdx, idx: activePosition.idx, mode: 'ACTIVE' }
            }
          },
        },
        event,
      )
    } else {
      latestGridProps.onCellKeyDown(
        {
          mode: 'ACTIVE',
          rowIdx: activePosition.rowIdx,
          row: latestGridProps.rows[activePosition.rowIdx]!,
          column,
          setActivePosition: (pos, opts) => latestGridProps.ref.current?.setActivePosition(pos, opts),
        },
        event,
      )
    }
    return {
      isGridDefaultPrevented: () => event.isGridDefaultPrevented(),
      isDefaultPrevented,
    }
  }

  async function pressShortcut(key: 'c' | 'x') {
    dispatchCellKeyDown({ key, ctrlKey: true })
    await Promise.resolve()
    await Promise.resolve()
    render()
  }

  function pressEditorKey(init: {
    key: string
    altKey?: boolean
    shiftKey?: boolean
    isComposing?: boolean
    keyCode?: number
    caret?: number
  }) {
    if (!latestTextareaEl || activePosition?.mode !== 'EDIT') {
      throw new Error('Editor is not open')
    }
    const currentValue = String(latestTextareaEl.props.value ?? '')
    const caret = init.caret ?? currentValue.length
    const textarea = {
      value: currentValue,
      selectionStart: caret,
      selectionEnd: caret,
      setRangeText(replacement: string, start: number, end: number, selectMode?: string) {
        this.value = this.value.slice(0, start) + replacement + this.value.slice(end)
        if (selectMode === 'end') {
          this.selectionStart = start + replacement.length
          this.selectionEnd = start + replacement.length
        }
      },
    }
    let stopped = false
    let prevented = false
    const onKeyDown = latestTextareaEl.props.onKeyDown as (event: {
      key: string
      altKey: boolean
      shiftKey: boolean
      keyCode: number
      nativeEvent: { isComposing: boolean }
      currentTarget: typeof textarea
      stopPropagation: () => void
      preventDefault: () => void
    }) => void
    onKeyDown({
      key: init.key,
      altKey: init.altKey ?? false,
      shiftKey: init.shiftKey ?? false,
      keyCode: init.keyCode ?? 0,
      nativeEvent: { isComposing: init.isComposing ?? false },
      currentTarget: textarea,
      stopPropagation: () => {
        stopped = true
      },
      preventDefault: () => {
        prevented = true
      },
    })

    // Simulate EditCell.handleKeyDown when the textarea does not stop propagation.
    if (!stopped && activePosition?.mode === 'EDIT') {
      if (init.key === 'Escape') {
        activePosition = { rowIdx: activePosition.rowIdx, idx: activePosition.idx, mode: 'ACTIVE' }
      } else if (init.key === 'Tab') {
        const nextIdx = activePosition.idx + (init.shiftKey ? -1 : 1)
        latestGridProps.ref.current?.setActivePosition(
          { rowIdx: activePosition.rowIdx, idx: nextIdx },
          { shouldFocus: true },
        )
      }
    }

    render()
    render()
    return { stopped, prevented, value: textarea.value }
  }

  function typeInEditor(nextValue: string, caret = nextValue.length) {
    if (!latestTextareaEl || activePosition?.mode !== 'EDIT') {
      throw new Error('Editor is not open')
    }
    const onInput = latestTextareaEl.props.onInput as (event: {
      currentTarget: { value: string; selectionStart: number }
    }) => void
    onInput({ currentTarget: { value: nextValue, selectionStart: caret } })
    render()
    render()
  }

  function getCellHighlight(row: number, col: number) {
    const idx = col + 1
    const column = { ...latestGridProps.columns[idx]!, idx } as RenderCellContentProps<GridRow>['column']
    const cellEl = latestGridProps.columns[idx]!.renderCell!({
      column,
      row: latestGridProps.rows[row]!,
      rowIdx: row,
      isCellEditable: true,
      tabIndex: -1,
      onRowChange: () => {},
    }) as unknown as ReactElementLike
    return {
      selected: cellEl.props['data-spec-selected'] === 'true',
      colSelected: cellEl.props['data-spec-col-selected'] === 'true',
    }
  }

  function getCellMeta(row: number, col: number) {
    const idx = col + 1
    const column = { ...latestGridProps.columns[idx]!, idx } as RenderCellContentProps<GridRow>['column']
    const cellEl = latestGridProps.columns[idx]!.renderCell!({
      column,
      row: latestGridProps.rows[row]!,
      rowIdx: row,
      isCellEditable: true,
      tabIndex: -1,
      onRowChange: () => {},
    }) as unknown as ReactElementLike
    return {
      selected: cellEl.props['data-spec-selected'] === 'true',
      colSelected: cellEl.props['data-spec-col-selected'] === 'true',
      rowSelected: cellEl.props['data-spec-row-selected'] === 'true',
      editing: cellEl.props['data-spec-editing'] === 'true',
    }
  }

  return {
    clickCell,
    clickRowHeader,
    doubleClickCell,
    doubleClickRowHeader,
    triggerColumnHeaderClick,
    clickColumnHeader,
    flushMicrotasks,
    pressArrow,
    pressShortcut,
    dispatchCellKeyDown,
    pressEditorKey,
    typeInEditor,
    getCellHighlight,
    getCellMeta,
    getRowHeight: (row: number) => latestGridProps.rowHeight(latestGridProps.rows[row]!),
    getGridProps: () => latestGridProps,
    getActivePosition: () => activePosition,
    getActivePositionCalls: () => [...activePositionCalls],
    getCellValue: (row: number, col: number) => cellData.get(makeCellKey(row, col)) ?? '',
    getClipboardWrites: () => [...clipboardWrites],
    emitActivePositionChange: (args: PositionChangeArgs<GridRow>) => {
      latestGridProps.onActivePositionChange(args)
      render()
    },
  }
}

describe('Acceptance (#52): 列選択から単一セルに移った後に列選択状態を残さない', () => {
  const originalWindow = globalThis.window

  beforeEach(() => {
    ;(globalThis as unknown as { window: Record<string, unknown> }).window = {
      addEventListener: () => {},
      removeEventListener: () => {},
    }
  })

  afterEach(() => {
    resetHooks()
    if (originalWindow === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window
    } else {
      ;(globalThis as unknown as { window: Window & typeof globalThis }).window = originalWindow
    }
  })

  const initialCells: Array<[number, number, string]> = [
    [0, 0, 'VAL_A1'],
    [1, 0, 'VAL_A2'],
    [2, 0, 'VAL_A3'],
    [0, 1, 'VAL_B1'],
    [1, 1, 'VAL_B2'],
  ]

  it('Scenario: A1 選択中に mousedown なしの列見出しクリック後に ArrowDown で A2 へ移っても切り取り対象は A2 だけになる', async () => {
    // Given A1 と A2 に異なる値があり、A1 を選択済みである
    const grid = createSpecEditorHarness(initialCells)
    grid.clickCell(0, 0)

    // When 列見出し A を mousedown なしの click() で選び、ArrowDown で A2 へ移って Ctrl+X を押す
    await grid.clickColumnHeader(0, { withMouseDown: false })
    grid.pressArrow('ArrowDown')
    await grid.pressShortcut('x')

    // Then 強調表示と切り取り対象は A2 だけで A1・A3 は変わらない
    expect(grid.getCellHighlight(0, 0)).toEqual({ selected: false, colSelected: false })
    expect(grid.getCellHighlight(1, 0)).toEqual({ selected: true, colSelected: false })
    expect(grid.getClipboardWrites()).toEqual(['VAL_A2'])
    expect(grid.getCellValue(0, 0)).toBe('VAL_A1')
    expect(grid.getCellValue(1, 0)).toBe('')
    expect(grid.getCellValue(2, 0)).toBe('VAL_A3')
  })

  it('Scenario: A1 選択中に mousedown なしの列見出しクリック後、B2 クリック→ArrowLeft で A2 へ移っても切り取り対象は A2 だけになる', async () => {
    // Given A1 と A2 に異なる値があり、A1 を選択済みである
    const grid = createSpecEditorHarness(initialCells)
    grid.clickCell(0, 0)

    // When 列見出し A を mousedown なしの click() で選び、B2 をクリック後に ArrowLeft で A2 へ移って Ctrl+X を押す
    await grid.clickColumnHeader(0, { withMouseDown: false })
    grid.clickCell(1, 1)
    grid.pressArrow('ArrowLeft')
    await grid.pressShortcut('x')

    // Then 強調表示と切り取り対象は A2 だけで A1・A3・B2 は変わらない
    expect(grid.getCellHighlight(0, 0)).toEqual({ selected: false, colSelected: false })
    expect(grid.getCellHighlight(1, 0)).toEqual({ selected: true, colSelected: false })
    expect(grid.getClipboardWrites()).toEqual(['VAL_A2'])
    expect(grid.getCellValue(0, 0)).toBe('VAL_A1')
    expect(grid.getCellValue(1, 0)).toBe('')
    expect(grid.getCellValue(2, 0)).toBe('VAL_A3')
    expect(grid.getCellValue(1, 1)).toBe('VAL_B2')
  })

  it.each([
    { label: '通常のマウスクリック', withMouseDown: true },
    { label: 'mousedown なしの click()', withMouseDown: false },
  ])('Scenario: 列見出し A を選んだ直後の列全体コピー・切り取りは維持される ($label)', async ({ withMouseDown }) => {
    // Given A1 を選択済みである
    const grid = createSpecEditorHarness(initialCells)
    grid.clickCell(0, 0)

    // When 列見出し A を選択して Ctrl+C、続いて Ctrl+X を押す
    await grid.clickColumnHeader(0, { withMouseDown })
    expect(grid.getCellHighlight(0, 0)).toEqual({ selected: true, colSelected: true })
    expect(grid.getCellHighlight(1, 0)).toEqual({ selected: true, colSelected: true })
    expect(grid.getCellHighlight(2, 0)).toEqual({ selected: true, colSelected: true })
    expect(grid.getCellHighlight(0, 1)).toEqual({ selected: false, colSelected: false })

    await grid.pressShortcut('c')
    expect(grid.getCellValue(0, 0)).toBe('VAL_A1')
    await grid.pressShortcut('x')

    // Then 列 A 全体がコピー・切り取りされ、列 B は変わらない
    expect(grid.getClipboardWrites()).toEqual([
      'VAL_A1\nVAL_A2\nVAL_A3',
      'VAL_A1\nVAL_A2\nVAL_A3',
    ])
    expect(grid.getCellValue(0, 0)).toBe('')
    expect(grid.getCellValue(1, 0)).toBe('')
    expect(grid.getCellValue(2, 0)).toBe('')
    expect(grid.getCellValue(0, 1)).toBe('VAL_B1')
    expect(grid.getCellValue(1, 1)).toBe('VAL_B2')
  })

  it('Scenario: 通常のマウス操作（A1 → 列 A → A2、および B2 経由）でも切り取り対象は A2 だけになる', async () => {
    // Direct A1 -> Col A -> A2
    const direct = createSpecEditorHarness(initialCells)
    direct.clickCell(0, 0)
    await direct.clickColumnHeader(0, { withMouseDown: true })
    direct.clickCell(1, 0)
    await direct.pressShortcut('x')
    expect(direct.getClipboardWrites()).toEqual(['VAL_A2'])
    expect(direct.getCellValue(0, 0)).toBe('VAL_A1')
    expect(direct.getCellValue(1, 0)).toBe('')

    // Via B2: A1 -> Col A -> B2 -> A2
    const viaB2 = createSpecEditorHarness(initialCells)
    viaB2.clickCell(0, 0)
    await viaB2.clickColumnHeader(0, { withMouseDown: true })
    viaB2.clickCell(1, 1)
    viaB2.clickCell(1, 0)
    await viaB2.pressShortcut('x')
    expect(viaB2.getClipboardWrites()).toEqual(['VAL_A2'])
    expect(viaB2.getCellValue(0, 0)).toBe('VAL_A1')
    expect(viaB2.getCellValue(1, 0)).toBe('')
    expect(viaB2.getCellValue(1, 1)).toBe('VAL_B2')
  })

  it('Scenario: 列見出しクリックの microtask 実行前に別セルをクリックしても列選択へ戻らない', async () => {
    // Given A1 を選択済みである
    const grid = createSpecEditorHarness(initialCells)
    grid.clickCell(0, 0)

    // When 列見出し A をクリック直後（microtask 前）に B2 をクリックし、microtask 完了後に Ctrl+X を押す
    grid.triggerColumnHeaderClick(0, { withMouseDown: false })
    grid.clickCell(1, 1)
    await grid.flushMicrotasks()
    await grid.pressShortcut('x')

    // Then B2 の単一セル選択が維持され、B2 だけが切り取られる
    expect(grid.getCellHighlight(1, 1)).toEqual({ selected: true, colSelected: false })
    expect(grid.getCellHighlight(0, 0)).toEqual({ selected: false, colSelected: false })
    expect(grid.getClipboardWrites()).toEqual(['VAL_B2'])
    expect(grid.getCellValue(1, 1)).toBe('')
    expect(grid.getCellValue(0, 0)).toBe('VAL_A1')
  })
})

describe('Regression (react-data-grid beta.64): active position, editor, keyboard APIs', () => {
  const originalWindow = globalThis.window

  beforeEach(() => {
    ;(globalThis as unknown as { window: Record<string, unknown> }).window = {
      addEventListener: () => {},
      removeEventListener: () => {},
    }
  })

  afterEach(() => {
    resetHooks()
    if (originalWindow === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window
    } else {
      ;(globalThis as unknown as { window: Window & typeof globalThis }).window = originalWindow
    }
  })

  const initialCells: Array<[number, number, string]> = [
    [0, 0, 'VAL_A1'],
    [1, 0, 'VAL_A2'],
    [2, 0, 'VAL_A3'],
    [0, 1, 'VAL_B1'],
  ]

  it('getRowKey と column undefined の onActivePositionChange を安全に処理する', () => {
    const grid = createSpecEditorHarness(initialCells)
    const props = grid.getGridProps()
    expect(props.getRowKey(props.rows[0]!)).toBe('1')
    expect(props.getRowKey(props.rows[2]!)).toBe('3')

    grid.clickCell(0, 0)
    expect(grid.getCellMeta(0, 0).selected).toBe(true)

    grid.emitActivePositionChange({ rowIdx: 0, row: props.rows[0], column: undefined })
    expect(grid.getCellMeta(0, 0)).toEqual({
      selected: false,
      colSelected: false,
      rowSelected: false,
      editing: false,
    })

    // ACTIVE mode onCellKeyDown with column: undefined safely resolves colFromArgs as null
    const noSelectionCopy = grid.dispatchCellKeyDown({ key: 'c', ctrlKey: true, columnUndefined: true })
    expect(noSelectionCopy.isGridDefaultPrevented()).toBe(false)
  })

  it('行番号セルのクリックで行選択になり、ダブルクリックでは編集を開かない', () => {
    const grid = createSpecEditorHarness(initialCells)
    grid.clickRowHeader(1)
    expect(grid.getCellMeta(1, 0)).toMatchObject({ selected: true, rowSelected: true, editing: false })
    expect(grid.getCellMeta(1, 1)).toMatchObject({ selected: true, rowSelected: true, editing: false })

    const dblEvent = grid.doubleClickRowHeader(1)
    expect(dblEvent.isGridDefaultPrevented()).toBe(true)
    expect(grid.getActivePosition()?.mode).toBe('ACTIVE')
    expect(grid.getCellMeta(1, 0).editing).toBe(false)
  })

  it('ダブルクリックで enableEditor を開いて Alt+Enter で行高を広げ、Enter / Shift+Enter で確定して shouldFocus 付きで移動する', () => {
    const grid = createSpecEditorHarness(initialCells)

    const dblEvent = grid.doubleClickCell(0, 0)
    expect(dblEvent.isGridDefaultPrevented()).toBe(true)
    expect(grid.getActivePosition()).toMatchObject({ rowIdx: 0, idx: 1, mode: 'EDIT' })
    expect(grid.getCellMeta(0, 0).editing).toBe(true)
    expect(grid.getRowHeight(0)).toBe(DEFAULT_HEIGHT)

    // Alt+Enter inserts newline and expands editing row height before commit
    const altEnter = grid.pressEditorKey({ key: 'Enter', altKey: true })
    expect(altEnter.stopped).toBe(true)
    expect(altEnter.prevented).toBe(true)
    expect(grid.getActivePosition()?.mode).toBe('EDIT')
    expect(grid.getRowHeight(0)).toBe(2 * DEFAULT_HEIGHT)
    expect(grid.getCellValue(0, 0)).toBe('VAL_A1')

    grid.typeInEditor('VAL_A1\nLINE2')
    expect(grid.getRowHeight(0)).toBe(2 * DEFAULT_HEIGHT)

    // Enter commits and moves down with { shouldFocus: true }
    const enter = grid.pressEditorKey({ key: 'Enter' })
    expect(enter.stopped).toBe(true)
    expect(enter.prevented).toBe(true)
    expect(grid.getCellValue(0, 0)).toBe('VAL_A1\nLINE2')
    expect(grid.getRowHeight(0)).toBe(2 * DEFAULT_HEIGHT)
    expect(grid.getActivePosition()).toMatchObject({ rowIdx: 1, idx: 1, mode: 'ACTIVE' })
    expect(grid.getActivePositionCalls().at(-1)).toEqual({
      position: { rowIdx: 1, idx: 1 },
      options: { shouldFocus: true },
    })

    // Shift+Enter on row 1 commits and moves up to row 0 with { shouldFocus: true }
    grid.doubleClickCell(1, 0)
    grid.typeInEditor('UPDATED_A2')
    grid.pressEditorKey({ key: 'Enter', shiftKey: true })
    expect(grid.getCellValue(1, 0)).toBe('UPDATED_A2')
    expect(grid.getActivePosition()).toMatchObject({ rowIdx: 0, idx: 1, mode: 'ACTIVE' })
    expect(grid.getActivePositionCalls().at(-1)).toEqual({
      position: { rowIdx: 0, idx: 1 },
      options: { shouldFocus: true },
    })

    // Enter on last row commits in place via onClose(true)
    grid.doubleClickCell(2, 0)
    grid.typeInEditor('UPDATED_A3')
    grid.pressEditorKey({ key: 'Enter' })
    expect(grid.getCellValue(2, 0)).toBe('UPDATED_A3')
    expect(grid.getActivePosition()).toMatchObject({ rowIdx: 2, idx: 1, mode: 'ACTIVE' })
  })

  it('Escape で編集破棄と一時行高を戻し、Tab で確定移動し、IME 変換中の Enter は確定しない', () => {
    const grid = createSpecEditorHarness(initialCells)

    // Alt+Enter expands height, then Escape discards changes and restores height
    grid.doubleClickCell(0, 0)
    grid.pressEditorKey({ key: 'Enter', altKey: true })
    expect(grid.getRowHeight(0)).toBe(2 * DEFAULT_HEIGHT)

    // IME composing Enter stops propagation and stays in EDIT mode
    const imeEnter = grid.pressEditorKey({ key: 'Enter', isComposing: true, keyCode: 229 })
    expect(imeEnter.stopped).toBe(true)
    expect(grid.getActivePosition()?.mode).toBe('EDIT')

    const esc = grid.pressEditorKey({ key: 'Escape' })
    expect(esc.stopped).toBe(false)
    expect(grid.getActivePosition()).toMatchObject({ rowIdx: 0, idx: 1, mode: 'ACTIVE' })
    expect(grid.getCellValue(0, 0)).toBe('VAL_A1')
    expect(grid.getRowHeight(0)).toBe(DEFAULT_HEIGHT)
    expect(grid.getCellMeta(0, 0).editing).toBe(false)

    // Tab commits edit and navigates to next column with editing state cleared
    grid.doubleClickCell(0, 0)
    grid.typeInEditor('TAB_SAVED')
    const tab = grid.pressEditorKey({ key: 'Tab' })
    expect(tab.stopped).toBe(false)
    expect(grid.getCellValue(0, 0)).toBe('TAB_SAVED')
    expect(grid.getActivePosition()).toMatchObject({ rowIdx: 0, idx: 2, mode: 'ACTIVE' })
    expect(grid.getCellMeta(0, 1)).toMatchObject({ selected: true, editing: false })
  })

  it('ACTIVE モードの直接入力・Undo/Redo・ブラウザ貼り付け・EDIT モード非干渉を維持する', () => {
    const undo = vi.fn()
    const redo = vi.fn()
    const grid = createSpecEditorHarness(initialCells, 3, 2, {
      clipboard: 'none',
      undoRedo: { canUndo: true, canRedo: true, undo, redo },
    })
    grid.clickCell(0, 0)

    // Direct input (printable char / F2) is NOT prevented so RDG enters EDIT mode
    const directChar = grid.dispatchCellKeyDown({ key: 'a' })
    expect(directChar.isGridDefaultPrevented()).toBe(false)
    expect(directChar.isDefaultPrevented()).toBe(false)

    const f2 = grid.dispatchCellKeyDown({ key: 'F2' })
    expect(f2.isGridDefaultPrevented()).toBe(false)

    // Ctrl+V with browser clipboard prevents RDG default (no edit mode) without blocking native paste
    const ctrlV = grid.dispatchCellKeyDown({ key: 'v', ctrlKey: true })
    expect(ctrlV.isGridDefaultPrevented()).toBe(true)
    expect(ctrlV.isDefaultPrevented()).toBe(false)

    // Undo / Redo in ACTIVE mode
    const ctrlZ = grid.dispatchCellKeyDown({ key: 'z', ctrlKey: true })
    expect(ctrlZ.isGridDefaultPrevented()).toBe(true)
    expect(ctrlZ.isDefaultPrevented()).toBe(true)
    expect(undo).toHaveBeenCalledTimes(1)

    const ctrlShiftZ = grid.dispatchCellKeyDown({ key: 'z', ctrlKey: true, shiftKey: true })
    expect(ctrlShiftZ.isGridDefaultPrevented()).toBe(true)
    expect(redo).toHaveBeenCalledTimes(1)

    const ctrlY = grid.dispatchCellKeyDown({ key: 'y', ctrlKey: true })
    expect(ctrlY.isGridDefaultPrevented()).toBe(true)
    expect(redo).toHaveBeenCalledTimes(2)

    // EDIT mode does not intercept Undo/Redo or Ctrl+V
    const editCtrlZ = grid.dispatchCellKeyDown({ key: 'z', ctrlKey: true, mode: 'EDIT' })
    expect(editCtrlZ.isGridDefaultPrevented()).toBe(false)
    expect(undo).toHaveBeenCalledTimes(1)

    const editCtrlV = grid.dispatchCellKeyDown({ key: 'v', ctrlKey: true, mode: 'EDIT' })
    expect(editCtrlV.isGridDefaultPrevented()).toBe(false)
  })

  it('列見出しクリックは setActivePosition に { shouldFocus: true } を渡す', async () => {
    const grid = createSpecEditorHarness(initialCells)
    grid.clickCell(1, 1)

    await grid.clickColumnHeader(0, { withMouseDown: true })
    expect(grid.getActivePositionCalls().at(-1)).toEqual({
      position: { rowIdx: 0, idx: 1 },
      options: { shouldFocus: true },
    })
  })
})
