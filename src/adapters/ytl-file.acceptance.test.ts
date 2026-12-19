import { describe, expect, it } from 'vitest'
import { YtlByteError, type YtlByteErrorCode } from '../core/io/ytl-bytes'
import { YtlParseError } from '../core/io/ytl-parser'
import { newYtlDocument, openYtlFile, prepareYtlDownload, type YtlDocument } from './ytl-file'

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0))

const concatBytes = (...parts: (Uint8Array | readonly number[])[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const mockFile = (name: string, bytes: Uint8Array) => ({
  name,
  arrayBuffer: (): Promise<ArrayBuffer> => Promise.resolve(new Uint8Array(bytes).buffer),
})

async function expectByteError(action: () => unknown, code: YtlByteErrorCode): Promise<void> {
  let caught: unknown
  try {
    await action()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(YtlByteError)
  expect((caught as YtlByteError).code).toBe(code)
}

describe('Acceptance: YTL ファイルアダプタ (#35)', () => {
  it('パスや拡張子だけの名前、対象外のファイルを拒否する', async () => {
    for (const name of ['.YTL', '.', '..', 'dir/name', 'dir\\name']) {
      expect(() => prepareYtlDownload({ ...newYtlDocument(), name })).toThrow('ファイル名')
    }
    await expect(openYtlFile(mockFile('draft.spec', ascii('@ver 0\n')))).rejects.toThrow('.ytl')
    await expect(openYtlFile(mockFile('draft.ytl.bak', ascii('@ver 0\n')))).rejects.toThrow('.ytl')
    expect(prepareYtlDownload({ ...newYtlDocument(), name: '  myytl  ' }).name).toBe('myytl.ytl')
  })

  it('座標が壊れていたら出力せず、削除したセルは再出力しない', async () => {
    for (const key of ['01-0', '0-01', 'a1-0', '1-0a', '1-', '-2', '9007199254740991-0', '0-9007199254740991']) {
      expect(() => prepareYtlDownload({ ...newYtlDocument(), cellData: new Map([[key, '値']]) })).toThrow('セル座標')
    }
    const { name, bytes } = prepareYtlDownload({
      ...newYtlDocument(), cellData: new Map([['0-0', ''], ['10-12', '残す']]),
    })
    expect((await openYtlFile(mockFile(name, bytes), 'utf-8'))?.cellData).toEqual(new Map([['10-12', '残す']]))
  })

  it('Scenario: 新規作成から再編集まで - サンプルなしで作成し login.ytl を往復できる', async () => {
    // Given: サンプル値のない空の新規仕様書にテストケースを入力する
    const created = newYtlDocument()
    const defaultSettings = { encoding: 'utf-8', bom: false, eol: 'lf', finalNewline: true } as const
    expect(created).toEqual({ name: 'untitled.ytl', settings: defaultSettings, cellData: new Map() })

    const cells = new Map([
      ['0-0', 'ID'], ['0-1', '操作'],
      ['1-0', 'TC-01'], ['1-1', 'IDを入力\nログインを押す'],
    ])
    const edited: YtlDocument = { ...created, name: 'login', cellData: cells }

    // When: login.ytl をダウンロードし、下書きのない別セッションで開く
    const downloaded = prepareYtlDownload(edited)
    const reopened = await openYtlFile(mockFile(downloaded.name, downloaded.bytes))

    // Then: 拡張子 .ytl が補完され、同じ内容を閲覧・再編集できる
    expect(downloaded.name).toBe('login.ytl')
    expect(reopened).toEqual({ name: 'login.ytl', settings: defaultSettings, cellData: cells })

    const updatedCells = new Map([...reopened!.cellData, ['1-2', '成功']])
    const resaved = prepareYtlDownload({ ...reopened!, cellData: updatedCells })
    expect(resaved.name).toBe('login.ytl')
    const secondOpen = await openYtlFile(mockFile(resaved.name, resaved.bytes))
    expect(secondOpen?.cellData).toEqual(updatedCells)
  })

  it('Scenario: 手元の仕様書を更新する - CP932 既存ファイルを元の名前と設定で再出力できる', async () => {
    // Given: CP932・CRLF・末尾改行なしの既存 .YTL ファイルがある
    const cp932Settings = { encoding: 'cp932', bom: false, eol: 'crlf', finalNewline: false } as const
    const cp932Bytes = concatBytes(ascii('@ver 0\r\n\r\n@A1\r\n'), [0x82, 0xa0])
    const opened = await openYtlFile(mockFile('Order.YTL', cp932Bytes))
    expect(opened).toEqual({ name: 'Order.YTL', settings: cp932Settings, cellData: new Map([['0-0', 'あ']]) })

    // When: 開いた内容を編集して元の名前のまま再出力する
    const updatedCells = new Map([['0-0', 'ソ'], ['0-1', 'ポ']])
    const downloaded = prepareYtlDownload({ ...opened!, cellData: updatedCells })
    const reloaded = await openYtlFile(mockFile(downloaded.name, downloaded.bytes))

    // Then: 大文字小文字を含む拡張子と CP932 設定を保ったまま更新内容を取得できる
    expect(downloaded.name).toBe('Order.YTL')
    expect(reloaded).toEqual({ name: 'Order.YTL', settings: cp932Settings, cellData: updatedCells })
    await expectByteError(
      () => prepareYtlDownload({ ...opened!, cellData: new Map([['0-0', '😀']]) }),
      'unencodable-character',
    )
  })

  it('Scenario: 疎な座標のセルを空セルで埋めずに 0 始まりの row-col キーで往復できる', async () => {
    // Given: 離れた座標と空白だけのセルを含む文書を用意する
    const sparse = new Map([
      ['0-0', '見出し'], ['1-26', 'AA2の値'], ['2-1', ' '], ['9999-25', 'Z10000の備考'],
    ])
    const doc: YtlDocument = { ...newYtlDocument(), name: 'sparse.ytl', cellData: sparse }

    // When: ダウンロード用バイト列を生成して開き直す
    const downloaded = prepareYtlDownload(doc)
    const reopened = await openYtlFile(mockFile(downloaded.name, downloaded.bytes))

    // Then: 値のあるセルだけが同じ座標キーで復元される
    expect(reopened?.cellData.size).toBe(sparse.size)
    expect(reopened?.cellData).toEqual(sparse)
  })

  it('Scenario: ファイル選択のキャンセルでは null を返し表を変えない', async () => {
    // Given / When: ファイル選択がキャンセルされた（null）
    const result = await openYtlFile(null)

    // Then: null を返す
    expect(result).toBeNull()
  })

  it('Scenario: 曖昧な文字コードや混在行末は選択を求め、指定後に開ける', async () => {
    // Given: UTF-8 と CP932 で解釈が異なる入力と、LF/CRLF 混在の入力
    const ambiguous = concatBytes(ascii('@ver 0\n\n@A1\n'), [0xc2, 0xa9], ascii('\n'))
    const mixedEol = ascii('@ver 0\r\n\n@A1\r\nx\n')

    // When / Then: 未指定ではエラーで選択を求め、指定すれば復号できる
    await expectByteError(() => openYtlFile(mockFile('amb.ytl', ambiguous)), 'ambiguous-encoding')
    const asUtf8 = await openYtlFile(mockFile('amb.ytl', ambiguous), 'utf-8')
    const asCp932 = await openYtlFile(mockFile('amb.ytl', ambiguous), 'cp932')
    expect(asUtf8?.cellData.get('0-0')).toBe('©')
    expect(asUtf8?.settings.encoding).toBe('utf-8')
    expect(asCp932?.cellData.get('0-0')).toBe('ﾂｩ')
    expect(asCp932?.settings.encoding).toBe('cp932')

    await expectByteError(() => openYtlFile(mockFile('mix.ytl', mixedEol)), 'mixed-eol')
    const resolved = await openYtlFile(mockFile('mix.ytl', mixedEol), undefined, 'crlf')
    expect(resolved?.settings.eol).toBe('crlf')
    expect(resolved?.cellData.get('0-0')).toBe('x')
  })

  it('Scenario: 読み込み失敗と空ファイル名のエラーをそのまま呼び出し元へ伝える', async () => {
    // Given: 構文不正・バイト列不正・I/O 失敗の入力
    const ioError = new Error('読み取りに失敗しました')
    const brokenFile = { name: 'io.ytl', arrayBuffer: () => Promise.reject(ioError) }

    // When / Then: 各エラーが加工されずに伝播し、空ファイル名は拒否される
    await expect(openYtlFile(mockFile('bad.ytl', ascii('@A0\nng')))).rejects.toBeInstanceOf(YtlParseError)
    await expectByteError(
      () => openYtlFile(mockFile('bin.ytl', concatBytes(ascii('@A1\n'), [0x81, 0x30]))),
      'invalid-bytes',
    )
    await expect(openYtlFile(brokenFile)).rejects.toBe(ioError)

    const base = newYtlDocument()
    expect(prepareYtlDownload({ ...base, name: 'spec' }).name).toBe('spec.ytl')
    expect(() => prepareYtlDownload({ ...base, name: '' })).toThrow(Error)
    expect(() => prepareYtlDownload({ ...base, name: '   ' })).toThrow(Error)
  })
})
