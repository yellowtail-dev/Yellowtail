import { describe, expect, it } from 'vitest'
import { openYtlFile, prepareYtlDownload } from '../adapters/ytl-file'
import { DEFAULT_HEIGHT } from '../core/cell-map'
import { applyEditedColumnChanges, editCellText } from './cell-edit'
import { multilineRowHeights } from './cell-height'

it.each(['\n', '\r\n', '\r'])('直接編集しても既存の改行 %j を保持する', eol => {
  expect(editCellText('one' + eol + 'two', 'one\ntwox', 8)).toBe('one' + eol + 'twox')
})
it('混在する改行を維持し、追加時は混在ならLF、統一されていればその形式を使う', () => {
  expect(editCellText('a\r\nb\nc', 'a\nB\n\nc', 4)).toBe('a\r\nB\n\nc')
  expect(editCellText('a\r\nb', 'a\n\nb', 3)).toBe('a\r\n\r\nb')
  expect(editCellText('ab', 'a\nb', 2)).toBe('a\nb')
})

it('連続する改行のどちらを削除したかをカーソル位置で区別する', () => {
  expect(editCellText('a\r\n\nb', 'a\nb', 1)).toBe('a\nb')
  expect(editCellText('a\r\n\nb', 'a\nb', 2)).toBe('a\r\nb')
})

it('文字を挿入した位置の前後にある複数の改行を維持する', () => {
  const text = 'A\r\nB\rC\nD\r\nE'
  expect(editCellText(text, 'A\nB\nCx\nD\nE', 6)).toBe('A\r\nB\rCx\nD\r\nE')
  expect(editCellText(text, 'A\nB\nC\nD\nE', 0)).toBe(text)
  expect(editCellText('A\r\nB\rC', 'start\nA\nB\nC', 6)).toBe('start\nA\r\nB\rC')
})

describe('Acceptance (#75): 確定時に対象列だけを最新セルマップへ反映する', () => {
  it('Scenario: B1 の編集中に A1 が切り取られた後、B1 を確定しても A1 を巻き戻さない', () => {
    // Given A1 の切り取りが完了して最新セルマップでは A1 が空だが、B1 編集開始時の行スナップショットには古い A1 が残っている
    const latest = new Map<string, string>([['0-2', 'keep-c1']])
    const staleEditedRow = { col_0: 'cut-src', col_1: 'draft-b1', col_2: 'old-c1' }

    // When B1（col_1, index 1）の行 0 の編集を確定する
    const next = applyEditedColumnChanges(latest, [staleEditedRow], [0], 'col_1', 1)

    // Then B1 だけが更新され、A1 は空のまま、C1 も最新値が保たれる
    expect(next.get('0-0')).toBeUndefined()
    expect(next.get('0-1')).toBe('draft-b1')
    expect(next.get('0-2')).toBe('keep-c1')
  })

  it('Scenario: 変更がない場合や空文字にした場合も疎マップの不変条件を保つ', () => {
    // Given A1 に既存値がある
    const latest = new Map<string, string>([['0-0', 'existing']])

    // When 同じ値で確定したときは参照を変えない
    const unchanged = applyEditedColumnChanges(latest, [{ col_0: 'existing' }], [0], 'col_0', 0)
    expect(unchanged).toBe(latest)

    // When 空文字で確定したときはキーを削除する
    const cleared = applyEditedColumnChanges(latest, [{ col_0: '' }], [0], 'col_0', 0)
    expect(cleared.has('0-0')).toBe(false)
  })

  it('Scenario: __proto__ などのプロトタイプ由来キーでも継承プロパティを読み取らない', () => {
    const latest = new Map<string, string>([['0-1', 'old']])
    const cleared = applyEditedColumnChanges(latest, [{ col_0: 'keep' }], [0], '__proto__', 1)
    expect(cleared.has('0-1')).toBe(false)

    const ownProtoRow = Object.create(null) as Record<string, unknown>
    ownProtoRow['__proto__'] = 'updated'
    const updated = applyEditedColumnChanges(latest, [ownProtoRow], [0], '__proto__', 1)
    expect(updated.get('0-1')).toBe('updated')
  })
})

describe('Acceptance (#81): セル内の単独 CR の直後でも Alt+Enter で空行を挿入できるようにする', () => {
  const encoder = new TextEncoder()

  function toYtlInputFile(name: string, bytes: Uint8Array) {
    return {
      name,
      async arrayBuffer(): Promise<ArrayBuffer> {
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      },
    }
  }

  function insertLineBreakBefore(original: string, target: string): string {
    const normalized = original.replace(/\r\n?/g, '\n')
    const caretBefore = normalized.indexOf(target)
    expect(caretBefore).toBeGreaterThan(0)
    const nextValue = normalized.slice(0, caretBefore) + '\n' + normalized.slice(caretBefore)
    return editCellText(original, nextValue, caretBefore + 1)
  }

  it('Scenario: セル内の単独 CR の直後でも Alt+Enter で空行を挿入できるようにする', async () => {
    // Given YTL の json-string で first\rsecond\nthird を含むセルを開く（\r は単独の CR）
    const sourceYtl = [
      '@ver 0',
      '',
      '@A1',
      '```json-string',
      '"first\\rsecond\\nthird"',
      '```',
      '',
    ].join('\n')
    const opened = await openYtlFile(toYtlInputFile('cr-cell.ytl', encoder.encode(sourceYtl)))
    expect(opened).not.toBeNull()
    const original = opened!.cellData.get('0-0')
    expect(original).toBe('first\rsecond\nthird')

    // When second の直前にカーソルを置いて Alt+Enter を 1 回押す
    const edited = insertLineBreakBefore(original!, 'second')

    // Then first と second の間に空行が入り、セルは 4 行になる
    expect(edited.split(/\r\n?|\n/)).toEqual(['first', '', 'second', 'third'])
    expect(edited.replace(/\r(?!\n)/g, '\n').split(/\r\n|\n/)).toEqual(['first', '', 'second', 'third'])
    expect(multilineRowHeights(new Map([['0-0', edited]])).get(0)).toBe(4 * DEFAULT_HEIGHT)

    // Then 出力した YTL を再度開いても 4 行で、既存の文字が欠落しない
    const updatedCells = new Map(opened!.cellData)
    updatedCells.set('0-0', edited)
    const output = prepareYtlDownload({ ...opened!, cellData: updatedCells })
    const reopened = await openYtlFile(toYtlInputFile(output.name, output.bytes))
    expect(reopened).not.toBeNull()
    const reloaded = reopened!.cellData.get('0-0')
    expect(reloaded).toBe(edited)
    expect(reloaded!.split(/\r\n?|\n/)).toEqual(['first', '', 'second', 'third'])
    expect(multilineRowHeights(reopened!.cellData).get(0)).toBe(4 * DEFAULT_HEIGHT)
  })

  it.each([
    {
      label: '単独 CR（混在 CR+LF）の直後',
      original: 'first\rsecond\nthird',
      beforeTarget: 'second',
      expectedLines: ['first', '', 'second', 'third'],
    },
    {
      label: '単独 CR（混在 CR+CRLF）の直後',
      original: 'first\rsecond\r\nthird',
      beforeTarget: 'second',
      expectedLines: ['first', '', 'second', 'third'],
    },
    {
      label: '単独 CR（統一 CR）の直後',
      original: 'first\rsecond',
      beforeTarget: 'second',
      expectedLines: ['first', '', 'second'],
    },
    {
      label: 'LF（統一 LF）の直後',
      original: 'first\nsecond',
      beforeTarget: 'second',
      expectedLines: ['first', '', 'second'],
    },
    {
      label: 'LF（混在 CR+LF）の直後',
      original: 'first\rsecond\nthird',
      beforeTarget: 'third',
      expectedLines: ['first', 'second', '', 'third'],
    },
    {
      label: 'CRLF（統一 CRLF）の直後',
      original: 'first\r\nsecond',
      beforeTarget: 'second',
      expectedLines: ['first', '', 'second'],
    },
    {
      label: 'CRLF（混在 CRLF+LF）の直後',
      original: 'first\r\nsecond\nthird',
      beforeTarget: 'second',
      expectedLines: ['first', '', 'second', 'third'],
    },
  ])('Scenario: $label で 1 回の操作につき表示上の改行が 1 つ増える', async ({
    original,
    beforeTarget,
    expectedLines,
  }) => {
    // Given 対象の改行を含むセルがある
    const beforeLines = original.split(/\r\n?|\n/)

    // When 改行直後の文字の前に Alt+Enter で 1 回改行を挿入する
    const edited = insertLineBreakBefore(original, beforeTarget)

    // Then 表示上の改行が 1 つ増え、既存の文字が欠落しない
    const afterLines = edited.split(/\r\n?|\n/)
    expect(afterLines).toHaveLength(beforeLines.length + 1)
    expect(afterLines).toEqual(expectedLines)
    expect(edited.replace(/\r(?!\n)/g, '\n').split(/\r\n|\n/)).toEqual(expectedLines)
    expect(multilineRowHeights(new Map([['0-0', edited]])).get(0)).toBe(expectedLines.length * DEFAULT_HEIGHT)

    // Then YTL へ出力して再度開いても同じ行数・内容が保たれる
    const output = prepareYtlDownload({
      name: 'eol-check.ytl',
      settings: { encoding: 'utf-8', bom: false, eol: 'lf', finalNewline: true },
      cellData: new Map([['0-0', edited]]),
    })
    const reopened = await openYtlFile(toYtlInputFile(output.name, output.bytes))
    expect(reopened?.cellData.get('0-0')).toBe(edited)
    expect(reopened?.cellData.get('0-0')?.split(/\r\n?|\n/)).toEqual(expectedLines)
  })

  it('回帰: 単独 CR の直後に複数改行が続く編集や文字削除でも行数が減らない', () => {
    expect(editCellText('first\rsecond\nthird', 'first\n\n\nsecond\nthird', 8)).toBe('first\r\r\rsecond\nthird')
    expect(editCellText('first\rsecond\nthird', 'first\n\n\nthird', 7)).toBe('first\r\r\rthird')
    expect(editCellText('first\rX\nthird', 'first\n\nthird', 6)).toBe('first\r\rthird')
    expect(editCellText('first\nsecond\r', 'first\nsecond\n\n', 14)).toBe('first\nsecond\r\r')
  })

  it('回帰: 単独 CR の直後に通常文字を挿入しても後続の LF を変えず、Alt+Enter 後の削除で元に戻る', () => {
    expect(editCellText('first\rsecond\nthird', 'first\nXsecond\nthird', 7)).toBe('first\rXsecond\nthird')
    const inserted = editCellText('first\rsecond\nthird', 'first\n\nsecond\nthird', 7)
    expect(inserted).toBe('first\r\rsecond\nthird')
    expect(editCellText(inserted, 'first\nsecond\nthird', 6)).toBe('first\rsecond\nthird')
  })
})
