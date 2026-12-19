import { describe, expect, it } from 'vitest'
import { version as appVersion } from '../../package.json'
import { decodeRecovery, encodeRecovery } from './recovery-json'
import { newYtlDocument, prepareYtlDownload, type YtlDocument } from './ytl-file'

const document: YtlDocument = {
  name: 'original.ytl',
  settings: { encoding: 'cp932', bom: false, eol: 'crlf', finalNewline: false },
  cellData: new Map([
    ['0-0', '  \t'],
    ['10-7', ' 😀\r\n一行\n二行\r三行\t '],
    ['50-2', ''],
  ]),
}
const failure = { code: 'unencodable-character', placement: { row: 10, column: 7 } }
const snapshot = {
  format: 'yellowtail-recovery',
  version: 1,
  appVersion,
  name: document.name,
  settings: document.settings,
  cells: [
    { row: 0, column: 0, value: '  \t' },
    { row: 10, column: 7, value: ' 😀\r\n一行\n二行\r三行\t ' },
    { row: 50, column: 2, value: '' },
  ],
  failure,
}
const utf8 = new TextEncoder()

describe('Acceptance: 復旧 JSON による編集内容の持ち出し', () => {
  it('CP932 で保存できない編集内容を復旧用の UTF-8 JSON に保持する', () => {
    // Given
    expect(() => prepareYtlDownload(document)).toThrow('CP932で表現できない文字があります')

    // When
    const bytes = encodeRecovery(document, failure)

    // Then
    expect(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))).toEqual(snapshot)
    expect(decodeRecovery(bytes)).toEqual({ doc: document, failure })
  })

  it.each(['', ' ../invalid\\name  '])('保存できない元のファイル名 %j も保持する', (name) => {
    // Given
    const doc = { ...newYtlDocument(), name }

    // When
    const restored = decodeRecovery(encodeRecovery(doc, null))

    // Then
    expect(restored).toEqual({ doc, failure: null })
  })

  it('異なるアプリのバージョンで作られた同一形式を読める', () => {
    // Given
    const payload = { ...snapshot, appVersion: '12.34.56', failure: { code: 'save-failed' } }

    // When
    const restored = decodeRecovery(utf8.encode(JSON.stringify(payload)))

    // Then
    expect(restored).toEqual({ doc: document, failure: payload.failure })
  })

  it('BOM 付き UTF-8 の設定と複数桁の座標を維持する', () => {
    const doc = {
      ...newYtlDocument(),
      settings: { encoding: 'utf-8', bom: true, eol: 'lf', finalNewline: true } as const,
      cellData: new Map([['1-2', 'A'], ['123-456', '  B  ']]),
    }
    expect(decodeRecovery(encodeRecovery(doc, null))).toEqual({ doc, failure: null })
  })

  it.each(['x0-0', '0-0x', '00-0', '0-01', '-1-0', '9007199254740991-0', '0-9007199254740991'])(
    '復元不能な座標 %s があれば不完全な JSON を出力しない',
    key => {
      const doc = { ...document, cellData: new Map([[key, 'value']]) }
      expect(() => encodeRecovery(doc, null)).toThrow('復旧 JSON の形式が不正です')
    },
  )

  it.each([
    ['別の形式', { format: 'other' }],
    ['未対応の形式バージョン', { version: 2 }],
    ['文字列型の形式バージョン', { version: '1' }],
    ['アプリバージョンの欠落', { appVersion: undefined }],
    ['空のアプリバージョン', { appVersion: ' ' }],
    ['ファイル名の型違い', { name: 42 }],
    ['設定の型違い', { settings: null }],
    ['未対応の文字コード', { settings: { ...snapshot.settings, encoding: 'shift-jis' } }],
    ['未対応の改行', { settings: { ...snapshot.settings, eol: 'cr' } }],
    ['BOM 設定の型違い', { settings: { ...snapshot.settings, bom: 'false' } }],
    ['最終改行設定の欠落', { settings: { ...snapshot.settings, finalNewline: undefined } }],
    ['CP932 と BOM の併用', { settings: { ...snapshot.settings, bom: true } }],
    ['セル一覧の型違い', { cells: {} }],
    ['セルの型違い', { cells: [null] }],
    ['セル内容の型違い', { cells: [{ ...snapshot.cells[0], value: 42 }] }],
    ['負の行座標', { cells: [{ ...snapshot.cells[0], row: -1 }] }],
    ['小数の列座標', { cells: [{ ...snapshot.cells[0], column: 1.5 }] }],
    ['文字列型の行座標', { cells: [{ ...snapshot.cells[0], row: '0' }] }],
    ['1 始まりの安全な整数を超える座標', { cells: [{ ...snapshot.cells[0], row: Number.MAX_SAFE_INTEGER }] }],
    ['重複セル座標', { cells: [snapshot.cells[0], snapshot.cells[0]] }],
    ['失敗情報の欠落', { failure: undefined }],
    ['失敗コードの型違い', { failure: { code: 42 } }],
    ['空の失敗コード', { failure: { code: '' } }],
    ['空白だけの失敗コード', { failure: { code: '  ' } }],
    ['失敗座標の型違い', { failure: { code: failure.code, placement: null } }],
    ['失敗位置の負の行', { failure: { code: failure.code, placement: { row: -1, column: 0 } } }],
    ['不完全な失敗座標', { failure: { code: failure.code, placement: { row: 1 } } }],
  ])('%sを含むファイルを拒否する', (_label, patch) => {
    // Given
    const bytes = utf8.encode(JSON.stringify({ ...snapshot, ...patch }))

    // When / Then
    expect(() => decodeRecovery(bytes)).toThrow('復旧 JSON の形式が不正です')
  })

  it('不正な UTF-8 と壊れた JSON を本文を含まないエラーで拒否する', () => {
    // Given
    const json = JSON.stringify(snapshot)
    const bytes = utf8.encode(json)
    bytes[bytes.indexOf(0xf0)] = 0xff
    const malformed = utf8.encode(json.replace('"original.ytl"', 'cell-content'))

    // When / Then
    for (const input of [bytes, malformed]) {
      expect(() => decodeRecovery(input)).toThrow(/^復旧 JSON の形式が不正です。UTF-8 の JSON として読み取れません。$/)
    }
    expect(() => decodeRecovery(utf8.encode('null'))).toThrow(/^復旧 JSON の形式が不正です$/)
  })

  it('入力値を表示せずに復元できない原因を区別する', () => {
    const read = (patch: object) => decodeRecovery(utf8.encode(JSON.stringify({ ...snapshot, ...patch })))
    expect(() => read({ format: 'another' })).toThrow('YellowTail')
    expect(() => read({ version: -1 })).toThrow('バージョン')
    expect(() => read({ settings: { ...snapshot.settings, bom: true } })).toThrow('文字コード')
    expect(() => read({ cells: [{ value: 'private' }] })).toThrow('座標または値')
    expect(() => read({ cells: [...snapshot.cells, snapshot.cells[0]] })).toThrow('同じ座標')
  })
})
