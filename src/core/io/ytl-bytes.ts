import type { ElementPlacement, Sheet } from '../models/sheet'
import { canEncodeCp932, decodeCp932, encodeCp932 } from './cp932'
import { parseYtl } from './ytl-parser'
import { stringifyYtl } from './ytl-writer'

export type YtlEncoding = 'utf-8' | 'cp932'
export type YtlEol = 'lf' | 'crlf'

export type YtlFileSettings = {
  encoding: YtlEncoding
  bom: boolean
  eol: YtlEol
  finalNewline: boolean
}

export type YtlReadResult = {
  sheet: Sheet
  settings: YtlFileSettings
}

export type YtlByteErrorCode =
  | 'ambiguous-encoding'
  | 'encoding-conflict'
  | 'invalid-bytes'
  | 'mixed-eol'
  | 'unencodable-character'
  | 'roundtrip-mismatch'
  | 'invalid-settings'

export class YtlByteError extends Error {
  readonly code: YtlByteErrorCode
  readonly placement?: ElementPlacement

  constructor(
    code: YtlByteErrorCode,
    message: string,
    placement?: ElementPlacement,
  ) {
    super(message)
    this.name = 'YtlByteError'
    this.code = code
    if (placement !== undefined) {
      this.placement = placement
    }
  }
}

const UTF8_BOM = new Uint8Array([0xef, 0xbb, 0xbf])
const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const utf8Encoder = new TextEncoder()

function tryDecode(bytes: Uint8Array, encoding: YtlEncoding): string | null {
  try {
    return encoding === 'utf-8' ? utf8Decoder.decode(bytes) : decodeCp932(bytes)
  } catch {
    return null
  }
}

function decodeBytes(bytes: Uint8Array, requested?: YtlEncoding) {
  const bom = UTF8_BOM.every((byte, index) => bytes[index] === byte)
  if (bom && requested === 'cp932') {
    throw new YtlByteError('encoding-conflict', 'UTF-8 BOM付きの入力とCP932指定が矛盾しています')
  }

  const body = bom ? bytes.subarray(UTF8_BOM.length) : bytes
  const encoding = bom ? 'utf-8' : requested
  const utf8 = encoding === 'cp932' ? null : tryDecode(body, 'utf-8')
  const cp932 = encoding === 'utf-8' ? null : tryDecode(body, 'cp932')
  if (utf8 !== null && cp932 !== null && utf8 !== cp932) {
    throw new YtlByteError('ambiguous-encoding', 'UTF-8とCP932で内容が異なります。文字コードを選択してください')
  }
  const text = utf8 ?? cp932
  if (text === null) {
    throw new YtlByteError('invalid-bytes', '指定の文字コードで可逆変換できないバイト列です')
  }
  const detected: YtlEncoding = utf8 !== null ? 'utf-8' : 'cp932'
  return { text, encoding: detected, bom }
}

function detectPhysicalEol(text: string, mixedEolChoice?: YtlEol): YtlEol {
  if (!text.includes('\r\n')) return 'lf'
  if (!/(^|[^\r])\n/.test(text)) return 'crlf'
  if (!mixedEolChoice) {
    throw new YtlByteError('mixed-eol', 'LFとCRLFが混在しています。保存時の行末を選択してください')
  }
  return mixedEolChoice
}

function validateSettings(settings: YtlFileSettings): void {
  if (
    (settings.encoding !== 'utf-8' && settings.encoding !== 'cp932') ||
    (settings.eol !== 'lf' && settings.eol !== 'crlf') ||
    typeof settings.bom !== 'boolean' ||
    typeof settings.finalNewline !== 'boolean'
  ) {
    throw new YtlByteError('invalid-settings', 'ファイル設定が不正です')
  }
  if (settings.encoding === 'cp932' && settings.bom) {
    throw new YtlByteError(
      'invalid-settings',
      'CP932 では BOM を設定できません',
    )
  }
}

function validateCellEncodability(sheet: Sheet, encoding: YtlEncoding): void {
  for (const { value, placement } of sheet.elements) {
    // u フラグにより正常なサロゲートペアは1コードポイントとして扱う。
    if (/[\ud800-\udfff]/u.test(value)) {
      throw new YtlByteError('unencodable-character', '孤立サロゲートを含むため保存できません', placement)
    }
    if (encoding === 'cp932' && !canEncodeCp932(value)) {
      throw new YtlByteError('unencodable-character', 'CP932で表現できない文字があります', placement)
    }
  }
}

function verifyRoundtrip(
  bytes: Uint8Array,
  expected: Sheet,
  settings: YtlFileSettings,
  formatted: string,
): void {
  let actual: Sheet
  try {
    const decoded = decodeBytes(bytes, settings.encoding)
    actual = parseYtl(decoded.text)
    if (decoded.bom !== settings.bom || decoded.text !== formatted) {
      throw new Error('文字列またはBOMの不一致')
    }
  } catch {
    throw new YtlByteError('roundtrip-mismatch', '保存予定のバイト列を元の文字列に復元できません')
  }

  // 出力順は配置順と異なり得る。空文字はパーサーと同じく未配置と扱う。
  const cells = new Map<string, string>()
  for (const { placement, value } of actual.elements) {
    cells.set(`${placement.row},${placement.column}`, value)
  }
  for (const { placement, value } of expected.elements) {
    if (value === '') continue
    const key = `${placement.row},${placement.column}`
    if (cells.get(key) !== value) {
      throw new YtlByteError('roundtrip-mismatch', '保存後にセルの値または位置が変わります', placement)
    }
    cells.delete(key)
  }
  if (cells.size) {
    throw new YtlByteError('roundtrip-mismatch', '保存後に余分なセルが発生します')
  }
}

export function readYtlBytes(
  bytes: Uint8Array,
  encoding?: YtlEncoding,
  mixedEolChoice?: YtlEol,
): YtlReadResult {
  const decoded = decodeBytes(bytes, encoding)
  const sheet = parseYtl(decoded.text)
  const eol = detectPhysicalEol(decoded.text, mixedEolChoice)

  return {
    sheet,
    settings: {
      encoding: decoded.encoding,
      bom: decoded.bom,
      eol,
      finalNewline: decoded.text.endsWith('\n'),
    },
  }
}

export function writeYtlBytes(
  sheet: Sheet,
  settings: YtlFileSettings,
): Uint8Array {
  validateSettings(settings)
  const serialized = stringifyYtl(sheet)
  validateCellEncodability(sheet, settings.encoding)

  const eolText = settings.eol === 'crlf' ? '\r\n' : '\n'
  const withEol =
    settings.eol === 'crlf' ? serialized.replace(/\n/g, '\r\n') : serialized
  const formatted = settings.finalNewline ? `${withEol}${eolText}` : withEol

  let outputBytes: Uint8Array
  if (settings.encoding === 'utf-8') {
    const bodyBytes = utf8Encoder.encode(formatted)
    if (settings.bom) {
      outputBytes = new Uint8Array(UTF8_BOM.length + bodyBytes.length)
      outputBytes.set(UTF8_BOM, 0)
      outputBytes.set(bodyBytes, UTF8_BOM.length)
    } else {
      outputBytes = bodyBytes
    }
  } else {
    try {
      outputBytes = encodeCp932(formatted)
    } catch {
      throw new YtlByteError(
        'unencodable-character',
        'CP932 で表現できない文字が含まれています',
      )
    }
  }

  verifyRoundtrip(outputBytes, sheet, settings, formatted)
  return outputBytes
}
