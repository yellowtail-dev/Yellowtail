import { describe, expect, it, vi } from 'vitest'
import { YtlParseError } from './ytl-parser'
import * as writer from './ytl-writer'
import * as cp932 from './cp932'
import { createSheet, type ElementPlacement, type Sheet } from '../models/sheet'
import {
  readYtlBytes,
  writeYtlBytes,
  YtlByteError,
  type YtlByteErrorCode,
  type YtlFileSettings,
} from './ytl-bytes'

type CellSpec = {
  row: number
  column: number
  value: string
}

const UTF8_BOM = [0xef, 0xbb, 0xbf] as const
const UTF8_A = [0xe3, 0x81, 0x82] as const // あ
const CP932_A = [0x82, 0xa0] as const // あ
const CP932_SO = [0x83, 0x5c] as const // ソ (2バイト目が 0x5C '\')
const CP932_PO = [0x83, 0x7c] as const // ポ (2バイト目が 0x7C '|')
const CP932_HALF_A = [0xb1] as const // ｱ
const CP932_HALF_GA = [0xb6, 0xde] as const // ｶﾞ
const AMBIGUOUS_C2_A9 = [0xc2, 0xa9] as const // UTF-8: © / CP932: ﾂｩ

function sheetFromCells(cells: readonly CellSpec[]): Sheet {
  return createSheet(
    cells.map(({ row, column, value }) => ({
      value,
      attributes: {},
      placement: { row, column },
    })),
  )
}

function normalizeCells(sheet: Sheet): CellSpec[] {
  return sheet.elements
    .map(({ placement, value }) => ({
      row: placement.row,
      column: placement.column,
      value,
    }))
    .sort((a, b) => a.row - b.row || a.column - b.column)
}

function expectSameCells(actual: Sheet, expected: Sheet): void {
  expect(normalizeCells(actual)).toEqual(normalizeCells(expected))
}

function asciiBytes(text: string): Uint8Array {
  return Uint8Array.from(text, (ch) => ch.charCodeAt(0))
}

function concatBytes(
  ...parts: readonly (Uint8Array | readonly number[])[]
): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function startsWithBytes(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) return false
  return prefix.every((b, i) => bytes[i] === b)
}

function endsWithBytes(bytes: Uint8Array, suffix: readonly number[]): boolean {
  if (bytes.length < suffix.length) return false
  const offset = bytes.length - suffix.length
  return suffix.every((b, i) => bytes[offset + i] === b)
}

function includesBytes(bytes: Uint8Array, pattern: readonly number[]): boolean {
  outer: for (let i = 0; i <= bytes.length - pattern.length; i++) {
    for (let j = 0; j < pattern.length; j++) {
      if (bytes[i + j] !== pattern[j]) continue outer
    }
    return true
  }
  return false
}

function inspectPhysicalEol(bytes: Uint8Array): {
  crlfCount: number
  bareLfCount: number
  bareCrCount: number
} {
  let crlfCount = 0
  let bareLfCount = 0
  let bareCrCount = 0
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x0d) {
      if (bytes[i + 1] === 0x0a) {
        crlfCount++
        i++
      } else {
        bareCrCount++
      }
    } else if (bytes[i] === 0x0a) {
      bareLfCount++
    }
  }
  return { crlfCount, bareLfCount, bareCrCount }
}

function expectByteError(
  fn: () => unknown,
  expectedCode: YtlByteErrorCode,
  expectedPlacement?: ElementPlacement,
): YtlByteError {
  let caught: unknown
  try {
    fn()
  } catch (error) {
    caught = error
  }

  expect(caught).toBeInstanceOf(YtlByteError)
  const err = caught as YtlByteError
  expect(err).toBeInstanceOf(Error)
  expect(err.name).toBe('YtlByteError')
  expect(err.code).toBe(expectedCode)
  expect(err.message.trim().length).toBeGreaterThan(0)
  expect(err.message).toMatch(/[ぁ-んァ-ヶ一-龠]/)
  if (expectedPlacement !== undefined) {
    expect(err.placement).toEqual(expectedPlacement)
  }
  return err
}

describe('Acceptance: YTL v0 バイト列入出力 (readYtlBytes / writeYtlBytes)', () => {
  describe('Issue #42 シナリオ', () => {
    it('Scenario: 変換できない文字 - CP932のBookに絵文字がある場合は置換せず座標と理由を返す', () => {
      const sheet = sheetFromCells([
        { row: 0, column: 0, value: 'あ' },
        { row: 1, column: 2, value: '確認😀' },
      ])
      const settings: YtlFileSettings = {
        encoding: 'cp932',
        bom: false,
        eol: 'lf',
        finalNewline: true,
      }

      expectByteError(
        () => writeYtlBytes(sheet, settings),
        'unencodable-character',
        { row: 1, column: 2 },
      )
    })

    it('Scenario: 曖昧な入力 - C2 A9 は自動判定で選択を求め、指定後に復号できる', () => {
      const bytes = concatBytes(
        asciiBytes('@ver 0\n\n@A1\n'),
        AMBIGUOUS_C2_A9,
        asciiBytes('\n'),
      )

      expectByteError(() => readYtlBytes(bytes), 'ambiguous-encoding')

      const asUtf8 = readYtlBytes(bytes, 'utf-8')
      expectSameCells(asUtf8.sheet, sheetFromCells([{ row: 0, column: 0, value: '©' }]))
      expect(asUtf8.settings).toEqual({
        encoding: 'utf-8',
        bom: false,
        eol: 'lf',
        finalNewline: true,
      })

      const asCp932 = readYtlBytes(bytes, 'cp932')
      expectSameCells(asCp932.sheet, sheetFromCells([{ row: 0, column: 0, value: 'ﾂｩ' }]))
      expect(asCp932.settings).toEqual({
        encoding: 'cp932',
        bom: false,
        eol: 'lf',
        finalNewline: true,
      })
    })
  })

  it('UTF-8 の補助平面文字を往復して保持する', () => {
    const sheet = sheetFromCells([{ row: 0, column: 0, value: '𠮷😀' }])
    const settings: YtlFileSettings = {
      encoding: 'utf-8', bom: false, eol: 'lf', finalNewline: false,
    }
    expectSameCells(readYtlBytes(writeYtlBytes(sheet, settings)).sheet, sheet)
  })

  it.each([
    { encoding: 'unknown', bom: false, eol: 'lf', finalNewline: false },
    { encoding: 'utf-8', bom: false, eol: 'unknown', finalNewline: false },
    { encoding: 'utf-8', bom: 'false', eol: 'lf', finalNewline: false },
    { encoding: 'utf-8', bom: false, eol: 'lf', finalNewline: 1 },
  ])('不正な設定を拒否する (%#)', (settings) => {
    expectByteError(
      () => writeYtlBytes(sheetFromCells([{ row: 0, column: 0, value: 'x' }]), settings as unknown as YtlFileSettings),
      'invalid-settings',
    )
  })

  describe('文字コード・BOM・行末・末尾改行の全組み合わせ', () => {
    const combinations: readonly YtlFileSettings[] = [
      { encoding: 'utf-8', bom: false, eol: 'lf', finalNewline: false },
      { encoding: 'utf-8', bom: false, eol: 'lf', finalNewline: true },
      { encoding: 'utf-8', bom: false, eol: 'crlf', finalNewline: false },
      { encoding: 'utf-8', bom: false, eol: 'crlf', finalNewline: true },
      { encoding: 'utf-8', bom: true, eol: 'lf', finalNewline: false },
      { encoding: 'utf-8', bom: true, eol: 'lf', finalNewline: true },
      { encoding: 'utf-8', bom: true, eol: 'crlf', finalNewline: false },
      { encoding: 'utf-8', bom: true, eol: 'crlf', finalNewline: true },
      { encoding: 'cp932', bom: false, eol: 'lf', finalNewline: false },
      { encoding: 'cp932', bom: false, eol: 'lf', finalNewline: true },
      { encoding: 'cp932', bom: false, eol: 'crlf', finalNewline: false },
      { encoding: 'cp932', bom: false, eol: 'crlf', finalNewline: true },
    ]

    it.each(combinations)(
      'encoding=$encoding bom=$bom eol=$eol finalNewline=$finalNewline を維持して往復できる',
      (settings) => {
        const sheet = sheetFromCells([{ row: 0, column: 0, value: 'あ' }])

        const bytes = writeYtlBytes(sheet, settings)
        const restored = readYtlBytes(bytes)

        expect(startsWithBytes(bytes, UTF8_BOM)).toBe(settings.bom)
        expect(
          includesBytes(bytes, settings.encoding === 'cp932' ? CP932_A : UTF8_A),
        ).toBe(true)

        const eolStats = inspectPhysicalEol(bytes)
        expect(eolStats.bareCrCount).toBe(0)
        if (settings.eol === 'crlf') {
          expect(eolStats.crlfCount).toBeGreaterThan(0)
          expect(eolStats.bareLfCount).toBe(0)
          expect(endsWithBytes(bytes, [0x0d, 0x0a])).toBe(settings.finalNewline)
        } else {
          expect(eolStats.bareLfCount).toBeGreaterThan(0)
          expect(eolStats.crlfCount).toBe(0)
          expect(endsWithBytes(bytes, [0x0a])).toBe(settings.finalNewline)
        }

        expect(restored.settings).toEqual(settings)
        expectSameCells(restored.sheet, sheet)
      },
    )

    it('CP932 で BOM ありの保存設定は拒否する', () => {
      const sheet = sheetFromCells([{ row: 0, column: 0, value: 'あ' }])

      expectByteError(
        () =>
          writeYtlBytes(sheet, {
            encoding: 'cp932',
            bom: true,
            eol: 'lf',
            finalNewline: false,
          }),
        'invalid-settings',
      )
    })
  })

  describe('CP932 の厳密なバイト列フィクスチャ', () => {
    it('あ(82 A0)・ソ(83 5C)・ポ(83 7C)・半角カナの正確なCP932バイト列を読み書きできる', () => {
      const fixture = concatBytes(
        asciiBytes('@ver 0\r\n\r\n@A1\r\n|'),
        CP932_A,
        asciiBytes('|'),
        CP932_SO,
        asciiBytes('|'),
        CP932_PO,
        asciiBytes('|'),
        CP932_HALF_A,
        asciiBytes('|'),
        CP932_HALF_GA,
        asciiBytes('|'),
      )
      const expectedSheet = sheetFromCells([
        { row: 0, column: 0, value: 'あ' },
        { row: 0, column: 1, value: 'ソ' },
        { row: 0, column: 2, value: 'ポ' },
        { row: 0, column: 3, value: 'ｱ' },
        { row: 0, column: 4, value: 'ｶﾞ' },
      ])

      const read = readYtlBytes(fixture)
      const written = writeYtlBytes(read.sheet, read.settings)

      expect(read.settings).toEqual({
        encoding: 'cp932',
        bom: false,
        eol: 'crlf',
        finalNewline: false,
      })
      expectSameCells(read.sheet, expectedSheet)
      expect(Array.from(written)).toEqual(Array.from(fixture))
    })
  })

  describe('BOM 優先・ASCII 既定・不正バイト列の検出', () => {
    it('UTF-8 BOM は最優先とし、C2 A9 も曖昧にせず UTF-8 として復号し、CP932 指定との矛盾を拒否する', () => {
      const bytesWithBom = concatBytes(
        UTF8_BOM,
        asciiBytes('@ver 0\n\n@A1\n'),
        AMBIGUOUS_C2_A9,
      )

      const auto = readYtlBytes(bytesWithBom)
      expect(auto.settings).toEqual({
        encoding: 'utf-8',
        bom: true,
        eol: 'lf',
        finalNewline: false,
      })
      expectSameCells(auto.sheet, sheetFromCells([{ row: 0, column: 0, value: '©' }]))

      const explicitUtf8 = readYtlBytes(bytesWithBom, 'utf-8')
      expect(explicitUtf8.settings.encoding).toBe('utf-8')
      expect(explicitUtf8.settings.bom).toBe(true)

      expectByteError(
        () => readYtlBytes(bytesWithBom, 'cp932'),
        'encoding-conflict',
      )
    })

    it('UTF-8 と CP932 で内容が一致する ASCII は既定で UTF-8 とし、明示指定があれば優先する', () => {
      const asciiOnly = asciiBytes('@ver 0\n\n@A1\nhello\n')

      const auto = readYtlBytes(asciiOnly)
      expect(auto.settings).toEqual({
        encoding: 'utf-8',
        bom: false,
        eol: 'lf',
        finalNewline: true,
      })
      expectSameCells(auto.sheet, sheetFromCells([{ row: 0, column: 0, value: 'hello' }]))

      const explicitCp932 = readYtlBytes(asciiOnly, 'cp932')
      expect(explicitCp932.settings).toEqual({
        encoding: 'cp932',
        bom: false,
        eol: 'lf',
        finalNewline: true,
      })
    })

    it('不正なバイト列および指定文字コードと一致しないバイト列を拒否する', () => {
      const invalidBoth = concatBytes(asciiBytes('@A1\n'), [0x81, 0x30])
      const invalidLead = concatBytes(asciiBytes('@A1\n'), [0x82])
      const cp932Only = concatBytes(asciiBytes('@A1\n'), CP932_A)
      const utf8Only = concatBytes(asciiBytes('@A1\n'), UTF8_A)
      const overlongUtf8 = concatBytes(asciiBytes('@A1\n'), [0xc0, 0xaf])

      expectByteError(() => readYtlBytes(invalidBoth), 'invalid-bytes')
      expectByteError(() => readYtlBytes(invalidLead), 'invalid-bytes')
      expectByteError(() => readYtlBytes(cp932Only, 'utf-8'), 'invalid-bytes')
      expectByteError(() => readYtlBytes(utf8Only, 'cp932'), 'invalid-bytes')
      expectByteError(() => readYtlBytes(overlongUtf8, 'utf-8'), 'invalid-bytes')
    })
  })

  describe('物理行末の判定', () => {
    it('物理行末が混在するときは明示的な選択を求め、セル内改行は維持する', () => {
      const mixed = asciiBytes('@ver 0\r\n\n@A1\r\nhello\n')

      expectByteError(() => readYtlBytes(mixed), 'mixed-eol')
      expectByteError(() => readYtlBytes(mixed, 'utf-8'), 'mixed-eol')
      const block = asciiBytes('@A1\r\n```crlf\nx\ny\r\n```')
      const { sheet, settings } = readYtlBytes(block, 'utf-8', 'lf')
      expect(settings.eol).toBe('lf')
      expect(sheet.elements[0].value).toBe('x\r\ny')
      expect(readYtlBytes(mixed, undefined, 'crlf').settings.eol).toBe('crlf')
      expect(readYtlBytes(asciiBytes('A\nB'), undefined, 'crlf').settings.eol).toBe('lf')
    })

    it('改行を含まない入力と空入力は既定で LF・末尾改行なしとして扱う', () => {
      const singleLine = asciiBytes('hello')
      const empty = new Uint8Array(0)

      const readSingle = readYtlBytes(singleLine)
      const readEmpty = readYtlBytes(empty)

      expect(readSingle.settings).toEqual({
        encoding: 'utf-8',
        bom: false,
        eol: 'lf',
        finalNewline: false,
      })
      expectSameCells(
        readSingle.sheet,
        sheetFromCells([{ row: 0, column: 0, value: 'hello' }]),
      )

      expect(readEmpty.settings).toEqual({
        encoding: 'utf-8',
        bom: false,
        eol: 'lf',
        finalNewline: false,
      })
      expect(readEmpty.sheet.elements).toEqual([])
    })
  })

  describe('非正規化と非可逆変換の検出', () => {
    it('UTF-8 では NFD を NFC へ正規化せずバイト列のまま往復できる', () => {
      const nfd = 'か\u3099'
      const nfdUtf8Bytes = [0xe3, 0x81, 0x8b, 0xe3, 0x82, 0x99]
      const sheet = sheetFromCells([{ row: 0, column: 0, value: nfd }])
      const settings: YtlFileSettings = {
        encoding: 'utf-8',
        bom: false,
        eol: 'lf',
        finalNewline: false,
      }

      const written = writeYtlBytes(sheet, settings)
      const restored = readYtlBytes(written, 'utf-8')

      expect(includesBytes(written, nfdUtf8Bytes)).toBe(true)
      expectSameCells(restored.sheet, sheet)
    })

    it('CP932 保存時に NFD を NFC へ暗黙変換せず座標と理由を返す', () => {
      const sheet = sheetFromCells([{ row: 2, column: 1, value: 'か\u3099' }])
      const settings: YtlFileSettings = {
        encoding: 'cp932',
        bom: false,
        eol: 'lf',
        finalNewline: false,
      }

      expectByteError(
        () => writeYtlBytes(sheet, settings),
        'unencodable-character',
        { row: 2, column: 1 },
      )
    })

    it('UTF-8 保存時に孤立サロゲートを U+FFFD へ置換せず座標と理由を返す', () => {
      const sheet = sheetFromCells([{ row: 0, column: 1, value: '\uD800' }])
      const settings: YtlFileSettings = {
        encoding: 'utf-8',
        bom: false,
        eol: 'lf',
        finalNewline: false,
      }

      expectByteError(
        () => writeYtlBytes(sheet, settings),
        'unencodable-character',
        { row: 0, column: 1 },
      )
    })
  })

  it('BOMは先頭の1個だけ除去し、構文エラーはパーサーから伝える', () => {
    const duplicate = concatBytes(UTF8_BOM, UTF8_BOM, asciiBytes('@ver 0'))
    expect(() => readYtlBytes(duplicate)).toThrow(YtlParseError)
    expect(() => readYtlBytes(asciiBytes('a\rb'))).toThrow(YtlParseError)
    expectByteError(() => readYtlBytes(concatBytes(UTF8_BOM, CP932_A)), 'invalid-bytes')
    expectByteError(() => readYtlBytes(Uint8Array.of(0xef, 0xbb), 'utf-8'), 'invalid-bytes')
    expectByteError(() => readYtlBytes(asciiBytes('\nx\r\n')), 'mixed-eol')
    expect(readYtlBytes(Uint8Array.of(0xef, 0xbb, 0x81), 'utf-8').sheet.elements[0].value)
      .toBe('\ufec1')
  })

  it('空文字は未配置と同様に照合し、CP932符号化の失敗時には出力しない', () => {
    const sheet = { elements: [{ value: '', placement: { row: 2, column: 4 }, attributes: {} }] }
    const settings = { encoding: 'cp932', bom: false, eol: 'lf', finalNewline: false } as const
    expect(readYtlBytes(writeYtlBytes(sheet, settings)).sheet.elements).toEqual([])
    const stub = vi.spyOn(cp932, 'encodeCp932').mockImplementationOnce(() => { throw new Error() })
    try {
      expectByteError(() => writeYtlBytes(sheet, settings), 'unencodable-character')
    } finally {
      stub.mockRestore()
    }
  })

  it.each(['@B1\noriginal', '@A1\nchanged', '@ver 0', '@A1\noriginal\nextra',
    '@ver 0\n\n@A1\noriginal\n', '@ver 0\r\n\r\n@A1\r\noriginal', '@A0'])(
    '符号化結果の位置・値・件数が変わった場合は出力しない (%#)',
    (corrupted) => {
      const sheet = sheetFromCells([{ row: 0, column: 0, value: 'original' }])
      const badBytes = new TextEncoder().encode(corrupted)
      const encoder = vi.spyOn(TextEncoder.prototype, 'encode').mockReturnValueOnce(badBytes)
      try {
        expectByteError(() => writeYtlBytes(sheet, {
          encoding: 'utf-8', bom: false, eol: 'lf', finalNewline: false,
        }), 'roundtrip-mismatch')
      } finally {
        encoder.mockRestore()
      }
    },
  )

  it.each(['@B1\noriginal', '@A1\nchanged', '@ver 0', '@A1\noriginal\nextra'])(
    '文字列化の時点でセルが変わっても再解析で検出する (%#)',
    (corrupted) => {
      const sheet = sheetFromCells([{ row: 0, column: 0, value: 'original' }])
      const stub = vi.spyOn(writer, 'stringifyYtl').mockReturnValueOnce(corrupted)
      try {
        expectByteError(() => writeYtlBytes(sheet, {
          encoding: 'utf-8', bom: false, eol: 'lf', finalNewline: false,
        }), 'roundtrip-mismatch')
      } finally {
        stub.mockRestore()
      }
    },
  )

  describe('セル内改行の独立性と既存設定の維持', () => {
    it('物理行末や文字コードの設定に関わらずセル内改行・座標・値を完全照合して復元できる', () => {
      const commonCells: CellSpec[] = [
        { row: 0, column: 0, value: 'LF\nセル' },
        { row: 1, column: 0, value: 'CRLF\r\nセル' },
        { row: 2, column: 0, value: '混在\nLFと\r\nCRLF' },
        { row: 3, column: 0, value: '単独\rCR' },
        { row: 4, column: 0, value: ' ' },
        { row: 4, column: 1, value: 'a|b\\c' },
        { row: 99, column: 25, value: 'Z100' },
      ]
      const utf8Sheet = sheetFromCells([
        ...commonCells,
        { row: 5, column: 0, value: '\uFEFFセル内BOM' },
      ])
      const cp932Sheet = sheetFromCells(commonCells)

      const cases: readonly { sheet: Sheet; settings: YtlFileSettings }[] = [
        {
          sheet: utf8Sheet,
          settings: { encoding: 'utf-8', bom: true, eol: 'crlf', finalNewline: false },
        },
        {
          sheet: cp932Sheet,
          settings: { encoding: 'cp932', bom: false, eol: 'lf', finalNewline: true },
        },
        {
          sheet: cp932Sheet,
          settings: { encoding: 'cp932', bom: false, eol: 'crlf', finalNewline: false },
        },
      ]

      for (const { sheet, settings } of cases) {
        const originalSheet = structuredClone(sheet)
        const originalSettings = structuredClone(settings)
        const bytes = writeYtlBytes(sheet, settings)
        const restored = readYtlBytes(bytes)

        expect(sheet).toEqual(originalSheet)
        expect(settings).toEqual(originalSettings)
        expect(restored.settings).toEqual(settings)
        expectSameCells(restored.sheet, sheet)

        const eolStats = inspectPhysicalEol(bytes)
        expect(eolStats.bareCrCount).toBe(0)
        if (settings.eol === 'crlf') {
          expect(eolStats.bareLfCount).toBe(0)
          expect(eolStats.crlfCount).toBeGreaterThan(0)
        } else {
          expect(eolStats.crlfCount).toBe(0)
          expect(eolStats.bareLfCount).toBeGreaterThan(0)
        }
      }
    })

    it('読み込んだ既存 Book の設定を編集後の保存でも暗黙に変更しない', () => {
      const originalBytes = concatBytes(
        asciiBytes('@ver 0\r\n\r\n@A1\r\n'),
        CP932_A,
      )
      const loaded = readYtlBytes(originalBytes)
      const editedSheet = sheetFromCells([
        ...loaded.sheet.elements.map((el) => ({
          row: el.placement.row,
          column: el.placement.column,
          value: el.value,
        })),
        { row: 1, column: 0, value: 'ソ' },
      ])

      const savedBytes = writeYtlBytes(editedSheet, loaded.settings)
      const reloaded = readYtlBytes(savedBytes)

      expect(startsWithBytes(savedBytes, UTF8_BOM)).toBe(false)
      expect(endsWithBytes(savedBytes, [0x0d, 0x0a])).toBe(false)
      expect(includesBytes(savedBytes, CP932_SO)).toBe(true)
      expect(reloaded.settings).toEqual({
        encoding: 'cp932',
        bom: false,
        eol: 'crlf',
        finalNewline: false,
      })
      expectSameCells(reloaded.sheet, editedSheet)
    })
  })
})
