import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  CellKeyDownArgs,
  CellKeyboardEvent,
  CellMouseArgs,
  CellSelectArgs,
  Column,
  DataGridHandle,
  RenderCellProps,
  RenderHeaderCellProps,
} from 'react-data-grid'
import { makeCellKey } from '../core/cell-map'
import type { GridRow } from './spec-editor-columns'

type HookRuntime = {
  slots: unknown[]
  cursor: number
  pendingEffects: Array<() => void>
  cleanups: Array<(() => void) | undefined>
}

const runtime: HookRuntime = vi.hoisted(() => ({
  slots: [],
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
      const setState = (next: T | ((prev: T) => T)) => {
        const current = runtime.slots[idx] as T
        runtime.slots[idx] = typeof next === 'function' ? (next as (prev: T) => T)(current) : next
      }
      return [runtime.slots[idx] as T, setState] as const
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
  props: Record<string, unknown>
}

type CapturedDataGridProps = {
  ref: { current: DataGridHandle | null }
  columns: Column<GridRow>[]
  rows: GridRow[]
  onSelectedCellChange: (args: CellSelectArgs<GridRow>) => void
  onCellClick: (args: CellMouseArgs<GridRow>, event: React.MouseEvent) => void
  onCellKeyDown: (args: CellKeyDownArgs<GridRow>, event: CellKeyboardEvent) => void
}

function resetHooks() {
  for (const cleanup of runtime.cleanups) {
    cleanup?.()
  }
  runtime.slots = []
  runtime.cursor = 0
  runtime.pendingEffects = []
  runtime.cleanups = []
}

function createSpecEditorHarness(initialCells: Array<[number, number, string]>, displayRowCount = 3, displayColCount = 2) {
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

  let selectedPosition: { rowIdx: number; idx: number } | null = null
  let latestGridProps!: CapturedDataGridProps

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
      clipboard: {
        writeText: async (text) => {
          clipboardWrites.push(text)
        },
      },
    }) as unknown as ReactElementLike

    const children = root.props.children as unknown[]
    const gridEl = children[1] as ReactElementLike
    latestGridProps = gridEl.props as unknown as CapturedDataGridProps

    latestGridProps.ref.current = {
      element: null,
      scrollToCell: () => {},
      selectCell: (position) => {
        if (
          position.rowIdx < -1 ||
          position.rowIdx >= latestGridProps.rows.length ||
          position.idx < 0 ||
          position.idx >= latestGridProps.columns.length
        ) {
          return
        }
        // react-data-grid@7.0.0-beta.59 omits onSelectedCellChange when position is unchanged.
        const samePosition =
          selectedPosition !== null &&
          selectedPosition.rowIdx === position.rowIdx &&
          selectedPosition.idx === position.idx
        selectedPosition = { rowIdx: position.rowIdx, idx: position.idx }
        if (!samePosition) {
          const column = latestGridProps.columns[position.idx]!
          const row = position.rowIdx >= 0 ? latestGridProps.rows[position.rowIdx] : undefined
          latestGridProps.onSelectedCellChange({
            rowIdx: position.rowIdx,
            row: row as GridRow,
            column: { ...column, idx: position.idx } as CellSelectArgs<GridRow>['column'],
          })
        }
      },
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
    latestGridProps.ref.current?.selectCell({ rowIdx: row, idx })
    render()
    const column = { ...latestGridProps.columns[idx]!, idx } as CellMouseArgs<GridRow>['column']
    latestGridProps.onCellClick(
      {
        rowIdx: row,
        row: latestGridProps.rows[row]!,
        column,
        selectCell: () => {
          latestGridProps.ref.current?.selectCell({ rowIdx: row, idx })
        },
      },
      { detail: 1 } as React.MouseEvent,
    )
    render()
  }

  function triggerColumnHeaderClick(col: number, options: { withMouseDown?: boolean } = {}) {
    const idx = col + 1
    if (options.withMouseDown !== false) {
      // HeaderCell.onMouseDown in react-data-grid selects header rowIdx = -1 before click.
      latestGridProps.ref.current?.selectCell({ rowIdx: -1, idx })
      render()
    }
    const column = { ...latestGridProps.columns[idx]!, idx } as RenderHeaderCellProps<GridRow>['column']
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
    if (!selectedPosition) {
      throw new Error('No selected cell')
    }
    const delta =
      direction === 'ArrowDown'
        ? { row: 1, col: 0 }
        : direction === 'ArrowUp'
          ? { row: -1, col: 0 }
          : direction === 'ArrowLeft'
            ? { row: 0, col: -1 }
            : { row: 0, col: 1 }
    latestGridProps.ref.current?.selectCell(
      {
        rowIdx: selectedPosition.rowIdx + delta.row,
        idx: selectedPosition.idx + delta.col,
      },
      { shouldFocusCell: true },
    )
    render()
  }

  async function pressShortcut(key: 'c' | 'x') {
    if (!selectedPosition || selectedPosition.rowIdx < 0) {
      throw new Error('Shortcut requires a selected data cell')
    }
    const column = {
      ...latestGridProps.columns[selectedPosition.idx]!,
      idx: selectedPosition.idx,
    } as CellKeyDownArgs<GridRow>['column']
    latestGridProps.onCellKeyDown(
      {
        mode: 'SELECT',
        rowIdx: selectedPosition.rowIdx,
        row: latestGridProps.rows[selectedPosition.rowIdx]!,
        column,
        selectCell: (pos, opts) => latestGridProps.ref.current?.selectCell(pos, opts),
      } as CellKeyDownArgs<GridRow>,
      {
        key,
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        preventDefault: () => {},
        preventGridDefault: () => {},
      } as CellKeyboardEvent,
    )
    await Promise.resolve()
    await Promise.resolve()
    render()
  }

  function getCellHighlight(row: number, col: number) {
    const idx = col + 1
    const column = { ...latestGridProps.columns[idx]!, idx } as RenderCellProps<GridRow>['column']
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

  return {
    clickCell,
    triggerColumnHeaderClick,
    clickColumnHeader,
    flushMicrotasks,
    pressArrow,
    pressShortcut,
    getCellHighlight,
    getCellValue: (row: number, col: number) => cellData.get(makeCellKey(row, col)) ?? '',
    getClipboardWrites: () => [...clipboardWrites],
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
