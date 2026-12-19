import { describe, expect, it } from 'vitest'
import { createSheet, type Sheet } from '../models/sheet'
import { parseYtl } from './ytl-parser'
import { stringifyYtl } from './ytl-writer'

type CellSpec = {
  row: number
  column: number
  value: string
}

function sheetFromCells(cells: readonly CellSpec[]): Sheet {
  return createSheet(
    cells.map(({ row, column, value }) => ({
      value,
      attributes: {},
      placement: { row, column },
    })),
  )
}

function normalizeElements(sheet: Sheet): CellSpec[] {
  return sheet.elements
    .map(({ placement, value }) => ({
      row: placement.row,
      column: placement.column,
      value,
    }))
    .sort((a, b) => a.row - b.row || a.column - b.column)
}

function expectSameCells(actual: Sheet, expected: Sheet): void {
  expect(normalizeElements(actual)).toEqual(normalizeElements(expected))
}

describe('Acceptance: Yellowtail Format v0 出力 (stringifyYtl)', () => {
  describe('大きく疎なブロックの座標指定', () => {
    it.each([
      // 高さ、幅、配置セル数、行単位の座標指定を使うか
      [31, 33, 33, false], // 面積 1,023
      [32, 32, 127, true], // 面積 1,024、充填率 1/8 未満
      [32, 32, 128, false], // ちょうど 1/8
      [32, 32, 129, false],
    ] as const)('%i行 × %i列に%iセルを置いた場合', (height, width, count, sparse) => {
      // すべての行と列を使い、既存の空行・空列の境界では分割されない配置にする。
      const sheet = sheetFromCells(Array.from({ length: count }, (_, i) => ({
        row: i % height,
        column: (i + Math.floor(i / width)) % width,
        value: 'x',
      })))
      const output = stringifyYtl(sheet)
      expect(output.split('\n').includes('@B2')).toBe(sparse)
      expectSameCells(parseYtl(output), sheet)
      expect(stringifyYtl(parseYtl(output))).toBe(output)
    })

    it('斜めに4,000セルを置いても矩形全体を展開せず、同じ行の近い値はまとめる', () => {
      const cells = Array.from({ length: 4_000 }, (_, row) => ({
        row, column: row * 3, value: 'x',
      }))
      const sheet = sheetFromCells([
        ...cells,
        { row: 0, column: 3, value: '近い値' },
        { row: 0, column: 7, value: '離れた値' },
      ])
      const output = stringifyYtl(sheet)
      expect(output.length).toBeLessThan(100_000)
      expect(output).toContain('|x|||近い値|\n')
      expect(output).toContain('@H1\n離れた値')
      expectSameCells(parseYtl(output), sheet)
      expect(stringifyYtl(parseYtl(output))).toBe(output)
    })
  })

  it('大量の改行を含むセルと、空行を挟む次の値を復元する', () => {
    const sheet = sheetFromCells([
      { row: 0, column: 0, value: '\n'.repeat(150_000) },
      { row: 2, column: 0, value: '次の値' },
    ])
    expectSameCells(parseYtl(stringifyYtl(sheet)), sheet)
  })

  it('配置順に依存せず、同じ行にある遠い列も空列を展開せずに保存する', () => {
    const sheet = sheetFromCells([
      { row: 0, column: 1_000_000, value: '右端' },
      { row: 0, column: 26, value: 'AA列' },
      { row: 0, column: 0, value: '左端' },
    ])
    const original = structuredClone(sheet)
    const output = stringifyYtl(sheet)
    expect(sheet).toEqual(original)
    expect(output).toContain('@AA1')
    expect(output.length).toBeLessThan(150)
    expectSameCells(parseYtl(output), sheet)
    expect(stringifyYtl({ elements: [...sheet.elements].reverse() })).toBe(output)
  })

  it('空文字だけのシートは値を配置せず、形式番号を保持する', () => {
    const text = stringifyYtl(sheetFromCells([{ row: 0, column: 0, value: '' }]))
    expect(text.trim()).toBe('@ver 0')
    expect(parseYtl(text).elements).toEqual([])
  })

  it('重複や不正な座標、v0 で復元できない属性を黙って捨てない', () => {
    const cell = { row: 0, column: 0, value: '文字列' }
    expect(() => stringifyYtl(sheetFromCells([cell, cell]))).toThrow(/同じ座標/)
    for (const invalid of [-1, 1.5, Number.MAX_SAFE_INTEGER]) {
      expect(() => stringifyYtl(sheetFromCells([{ ...cell, column: invalid }]))).toThrow(/不正な座標/)
      expect(() => stringifyYtl(sheetFromCells([{ ...cell, row: invalid }]))).toThrow(/不正な座標/)
    }
    const sheet = sheetFromCells([cell])
    sheet.elements[0].attributes = { label: '重要' }
    expect(() => stringifyYtl(sheet)).toThrow(/attributes/)
  })

  it('@ver 0 を出力し、A1 と Z10000 だけのスパース配置を巨大な矩形に展開しない', () => {
    // Given
    const sheet = sheetFromCells([
      { row: 0, column: 0, value: '開始' },
      { row: 9999, column: 25, value: '備考' },
    ])

    // When
    const output = stringifyYtl(sheet)
    const lines = output.split(/\r\n|\n/)

    // Then
    expect(lines[0]).toBe('@ver 0')
    expect(lines).toContain('@Z10000')
    expect(lines.length).toBeLessThan(20)
    expect(output.length).toBeLessThan(200)
    expectSameCells(parseYtl(output), sheet)
  })

  it('行差2以上で座標を再指定し、連続行の冗長座標・列幅用の空白・余分な空行を加えない', () => {
    // Given
    const sheet = sheetFromCells([
      { row: 0, column: 0, value: 'A' },
      { row: 0, column: 1, value: 'とても長い見出し' },
      { row: 1, column: 0, value: '1' },
      { row: 1, column: 1, value: 'x' },
      { row: 3, column: 0, value: '離れ1' },
      { row: 3, column: 1, value: '離れ2' },
    ])

    // When
    const output = stringifyYtl(sheet)
    const lines = output.split(/\r\n|\n/)

    // Then
    expect(lines[0]).toBe('@ver 0')
    expect(lines).not.toContain('@A2')
    expect(lines).toContain('@A4')
    expect(lines).toContain('|A|とても長い見出し|')
    expect(lines).toContain('|1|x|')
    expect(lines).toContain('|離れ1|離れ2|')
    expect(output).not.toMatch(/(?:\r?\n){3,}/)
    expectSameCells(parseYtl(output), sheet)
  })

  describe('ブロック全体の連続空列境界 (2列 vs 3列)', () => {
    it('ブロック全体の連続空列が2列なら左右を分けずに1つの表として出力する', () => {
      // Given (A列とD列に値があり、B・C列の2列が空)
      const sheet = sheetFromCells([
        { row: 0, column: 0, value: 'L1' },
        { row: 0, column: 3, value: 'R1' },
        { row: 1, column: 0, value: 'L2' },
        { row: 1, column: 3, value: 'R2' },
      ])

      // When
      const output = stringifyYtl(sheet)
      const lines = output.split(/\r\n|\n/)

      // Then
      expect(lines).not.toContain('@D1')
      expect(lines).toContain('|L1|||R1|')
      expect(lines).toContain('|L2|||R2|')
      expectSameCells(parseYtl(output), sheet)
    })

    it('単一行では3列空いても別行の中間列でつながるならブロック全体で分割しない', () => {
      // Given (1行目はA・E列のみだが、2行目のC列に値があるためブロック全体の連続空列は最大1列)
      const sheet = sheetFromCells([
        { row: 0, column: 0, value: 'L1' },
        { row: 0, column: 4, value: 'R1' },
        { row: 1, column: 0, value: 'L2' },
        { row: 1, column: 2, value: 'M2' },
        { row: 1, column: 4, value: 'R2' },
      ])

      // When
      const output = stringifyYtl(sheet)
      const lines = output.split(/\r\n|\n/)

      // Then
      expect(lines).not.toContain('@E1')
      expect(lines).toContain('|L1||||R1|')
      expect(lines).toContain('|L2||M2||R2|')
      expectSameCells(parseYtl(output), sheet)
    })

    it('ブロック全体で連続空列が3列以上なら左右を別ブロックに分ける', () => {
      // Given (全行でB・C・D列の3列が空)
      const sheet = sheetFromCells([
        { row: 0, column: 0, value: 'L1' },
        { row: 0, column: 4, value: 'R1' },
        { row: 1, column: 0, value: 'L2' },
        { row: 1, column: 4, value: 'R2' },
      ])

      // When
      const output = stringifyYtl(sheet)
      const lines = output.split(/\r\n|\n/)

      // Then
      expect(lines).toContain('@E1')
      expect(lines).not.toContain('|L1||||R1|')
      expect(lines).not.toContain('|L2||||R2|')
      expectSameCells(parseYtl(output), sheet)
    })
  })

  it('表の途中にある複数行セルを表の連続性を保ったまま別ブロックで出力し復元できる', () => {
    // Given
    const sheet = sheetFromCells([
      { row: 0, column: 0, value: 'ID' },
      { row: 0, column: 1, value: '操作' },
      { row: 0, column: 2, value: '期待結果' },
      { row: 1, column: 0, value: '001' },
      { row: 1, column: 1, value: 'IDを入力\r\nログインを押す' },
      { row: 1, column: 2, value: '成功' },
      { row: 2, column: 0, value: '002' },
      { row: 2, column: 1, value: '通常操作' },
      { row: 2, column: 2, value: '正常' },
      { row: 3, column: 0, value: '003' },
      { row: 3, column: 1, value: '1行目\n2行目' },
      { row: 3, column: 2, value: '完了' },
    ])

    // When
    const output = stringifyYtl(sheet)
    const lines = output.split(/\r\n|\n/)

    // Then
    expect(lines).toContain('|ID|操作|期待結果|')
    expect(lines).toContain('|001||成功|')
    expect(lines).toContain('|002|通常操作|正常|')
    expect(lines).toContain('|003||完了|')
    expect(lines).not.toContain('@A3')
    expect(lines).toContain('@B2')
    expect(lines).toContain('@B4')
    expectSameCells(parseYtl(output), sheet)
  })

  it('Markdown区切り行と衝突する実データを欠落させずに復元できる', () => {
    // Given (複数列表の2行目と1列の2行目に区切り行形式の実データ)
    const sheet = sheetFromCells([
      { row: 0, column: 0, value: '項目' },
      { row: 0, column: 1, value: '値' },
      { row: 1, column: 0, value: '---' },
      { row: 1, column: 1, value: ':---:' },
      { row: 2, column: 0, value: '次' },
      { row: 2, column: 1, value: 'データ' },
      { row: 5, column: 0, value: '見出し' },
      { row: 6, column: 0, value: ' --- ' },
    ])

    // When
    const output = stringifyYtl(sheet)

    // Then
    expectSameCells(parseYtl(output), sheet)
  })

  it('空白・縦棒・Windowsパス・可変長フェンス・LF/CRLF混在・単独CRを復元できる', () => {
    // Given
    const sheet = sheetFromCells([
      // 表内の空白・縦棒・Windowsパス
      { row: 0, column: 0, value: ' ' },
      { row: 0, column: 1, value: '   ' },
      { row: 0, column: 2, value: '\t' },
      { row: 0, column: 3, value: '  前後空白  ' },
      { row: 0, column: 4, value: '\u3000全角\u3000' },
      { row: 1, column: 0, value: 'a|b' },
      { row: 1, column: 1, value: '|両端縦棒|' },
      { row: 1, column: 2, value: 'C:\\new\\test' },
      { row: 1, column: 3, value: '\\\\server\\share\\a|b' },
      { row: 1, column: 4, value: 'C:\\trailing\\' },
      // 単独セルの縦棒・制御行衝突・可変長フェンス・各種改行
      { row: 4, column: 0, value: '|単独両端縦棒|' },
      { row: 5, column: 0, value: '@A1' },
      { row: 6, column: 0, value: '@ver 0' },
      { row: 7, column: 0, value: '先頭\n```\n末尾' },
      { row: 8, column: 0, value: '```\n````\n本文' },
      { row: 9, column: 0, value: '```inline' },
      { row: 10, column: 0, value: 'LF1\nLF2' },
      { row: 11, column: 0, value: 'CRLF1\r\nCRLF2' },
      { row: 12, column: 0, value: '混在\nLFと\r\nCRLF' },
      { row: 13, column: 0, value: '単独\rCR' },
      { row: 14, column: 0, value: '\n前後空行\n' },
    ])

    // When
    const output = stringifyYtl(sheet)

    // Then
    expect(output.replace(/\r\n/g, '')).not.toContain('\r')
    expectSameCells(parseYtl(output), sheet)
  })

  describe('Scenario: 正規化', () => {
    const unnormalizedInput = [
      '',
      '@a1',
      'タイトル',
      '@a2',
      'サブタイトル',
      '',
      '',
      '',
      '@a5',
      '|ID|名前|結果|',
      '|---|---|---|',
      '|001||OK|',
      '@a7',
      '|002|Bob|NG|',
      '',
      '',
      '@b6',
      '```crlf',
      '補足1',
      '補足2',
      '```',
      '',
      '',
      '@z10',
      'メモ',
      '',
    ].join('\n')

    it('1回目の保存から元の座標と値が一致し、小文字座標や冗長指定が正規化される', () => {
      // Given
      const original = parseYtl(unnormalizedInput)

      // When
      const firstOutput = stringifyYtl(original)
      const afterFirst = parseYtl(firstOutput)
      const secondOutput = stringifyYtl(afterFirst)
      const afterSecond = parseYtl(secondOutput)
      const firstLines = firstOutput.split(/\r\n|\n/)

      // Then
      expect(firstLines[0]).toBe('@ver 0')
      expect(firstLines).not.toContain('@a1')
      expect(firstLines).not.toContain('@a2')
      expect(firstLines).not.toContain('@A2')
      expect(firstLines).not.toContain('@a7')
      expect(firstLines).not.toContain('@A7')
      expect(firstLines).toContain('@A5')
      expect(firstLines).toContain('@Z10')
      expect(firstOutput).not.toMatch(/(?:\r?\n){3,}/)
      expectSameCells(afterFirst, original)
      expectSameCells(afterSecond, original)
    })

    it('2回目の保存出力は1回目と文字列として完全に一致する（冪等性）', () => {
      // Given
      const firstSheet = parseYtl(unnormalizedInput)

      // When
      const firstOutput = stringifyYtl(firstSheet)
      const secondOutput = stringifyYtl(parseYtl(firstOutput))

      // Then
      expect(secondOutput).toBe(firstOutput)
    })
  })

  describe('Scenario: Git差分', () => {
    it('A1だけを複数行にしても、表の開始位置と区切りに似た3行目を維持する', () => {
      const original = parseYtl('@A1\n|A||\n|x|y|\n|---|:---:|\n|p|q|')
      const before = stringifyYtl(original)
      const edited = parseYtl(before)
      edited.elements[0].value = 'A\nB'
      const after = stringifyYtl(edited)

      expect(after.split('\n\n')[1]).toBe(before.split('\n\n')[1].replace('|A||', '|||'))
      expect(after).toContain('|x|y|\n|---|:---:|\n|p|q|')
      expectSameCells(parseYtl(after), edited)
      expect(stringifyYtl(parseYtl(after))).toBe(after)
    })

    it('先頭の複数行セルに続く2行目が区切り形式なら、空の表を出さずに値を保持する', () => {
      const sheet = sheetFromCells([
        { row: 4, column: 2, value: 'A\r\nB' },
        { row: 5, column: 2, value: '---' },
        { row: 5, column: 3, value: ':---:' },
      ])
      const output = stringifyYtl(sheet)
      expect(output).not.toMatch(/^\|/m)
      expectSameCells(parseYtl(output), sheet)
      expect(stringifyYtl(parseYtl(output))).toBe(output)
    })

    it('標準出力済みの連続した表で既存セルの文字だけを変更すると対象行だけが変わる', () => {
      // Given
      const baseCells: CellSpec[] = [
        { row: 0, column: 0, value: '仕様タイトル' },
        { row: 2, column: 0, value: 'ID' },
        { row: 2, column: 1, value: '項目' },
        { row: 2, column: 2, value: '結果' },
        { row: 3, column: 0, value: '001' },
        { row: 3, column: 1, value: '短い' },
        { row: 3, column: 2, value: 'OK' },
        { row: 4, column: 0, value: '002' },
        { row: 4, column: 1, value: '維持行' },
        { row: 4, column: 2, value: 'OK' },
        { row: 5, column: 0, value: '003' },
        { row: 5, column: 1, value: '最終行' },
        { row: 5, column: 2, value: 'NG' },
      ]
      const before = stringifyYtl(sheetFromCells(baseCells))

      // When
      const editedSheet = sheetFromCells(
        baseCells.map((cell) =>
          cell.row === 3 && cell.column === 1
            ? { ...cell, value: 'とても長い変更後の項目名' }
            : cell,
        ),
      )
      const after = stringifyYtl(editedSheet)
      const beforeLines = before.split(/\r\n|\n/)
      const afterLines = after.split(/\r\n|\n/)
      const changedIndexes = beforeLines
        .map((line, index) => (line !== afterLines[index] ? index : -1))
        .filter((index) => index !== -1)

      // Then
      expect(afterLines).toHaveLength(beforeLines.length)
      expect(changedIndexes).toHaveLength(1)
      expect(beforeLines[changedIndexes[0]]).toContain('短い')
      expect(afterLines[changedIndexes[0]]).toContain('とても長い変更後の項目名')
      expectSameCells(parseYtl(after), editedSheet)
    })
  })
})
