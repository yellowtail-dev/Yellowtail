import { version as appVersion } from '../../package.json'
import { makeCellKey } from '../core/cell-map'
import type { YtlFileSettings } from '../core/io/ytl-bytes'
import type { YtlDocument } from './ytl-file'

export type RecoveryFailure = {
  code: string
  placement?: { row: number; column: number }
}

const FORMAT = 'yellowtail-recovery'
const VERSION = 1
const CELL_KEY = /^(0|[1-9]\d*)-(0|[1-9]\d*)$/
const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const utf8Encoder = new TextEncoder()

function invalidRecovery(detail?: string): never {
  // JSON.parse の例外には入力断片が含まれるため、検証箇所だけを案内する。
  throw new Error('復旧 JSON の形式が不正です' + (detail ? '。' + detail : ''))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCoordinate(value: unknown): value is number {
  // 表示時に 1 を足しても安全な整数に収める。
  return typeof value === 'number' && Number.isSafeInteger(value) &&
    value >= 0 && value < Number.MAX_SAFE_INTEGER
}

function readSettings(value: unknown): YtlFileSettings {
  if (!isRecord(value)) invalidRecovery()
  const { encoding, bom, eol, finalNewline } = value
  if (
    (encoding !== 'utf-8' && encoding !== 'cp932') ||
    typeof bom !== 'boolean' || (encoding === 'cp932' && bom) ||
    (eol !== 'lf' && eol !== 'crlf') ||
    typeof finalNewline !== 'boolean'
  ) invalidRecovery('文字コード、BOM、改行の設定を確認してください。')
  return { encoding, bom, eol, finalNewline }
}

function readFailure(value: unknown): RecoveryFailure | null {
  if (value === null) return null
  if (!isRecord(value) || typeof value.code !== 'string' || !value.code.trim()) {
    invalidRecovery()
  }
  const { code, placement } = value
  if (placement === undefined) return { code }
  if (!isRecord(placement) || !isCoordinate(placement.row) || !isCoordinate(placement.column)) {
    invalidRecovery()
  }
  return { code, placement: { row: placement.row, column: placement.column } }
}

export function encodeRecovery(
  doc: YtlDocument,
  failure: RecoveryFailure | null,
): Uint8Array {
  const cells = Array.from(doc.cellData, ([key, value]) => {
    const match = CELL_KEY.exec(key)
    if (!match || typeof value !== 'string') invalidRecovery()
    const row = Number(match[1])
    const column = Number(match[2])
    if (!isCoordinate(row) || !isCoordinate(column)) invalidRecovery()
    return { row, column, value }
  })
  if (typeof doc.name !== 'string') invalidRecovery()
  return utf8Encoder.encode(JSON.stringify({
    format: FORMAT,
    version: VERSION,
    appVersion,
    name: doc.name,
    settings: readSettings(doc.settings),
    cells,
    failure: readFailure(failure),
  }))
}

export function decodeRecovery(
  bytes: Uint8Array,
): { doc: YtlDocument; failure: RecoveryFailure | null } {
  let snapshot: unknown
  try {
    snapshot = JSON.parse(utf8Decoder.decode(bytes))
  } catch {
    invalidRecovery('UTF-8 の JSON として読み取れません。')
  }
  if (!isRecord(snapshot)) invalidRecovery()
  const { format, version, appVersion, name, settings, cells, failure } = snapshot
  if (format !== FORMAT) invalidRecovery('YellowTail の復旧ファイルを選択してください。')
  if (version !== VERSION) invalidRecovery('この復旧形式のバージョンには対応していません。')
  if (
    typeof appVersion !== 'string' || !appVersion.trim() ||
    typeof name !== 'string' || !Array.isArray(cells)
  ) invalidRecovery()

  const doc: YtlDocument = { name, settings: readSettings(settings), cellData: new Map() }
  const restoredFailure = readFailure(failure)
  for (const cell of cells) {
    if (!isRecord(cell)) invalidRecovery()
    const { row, column, value } = cell
    if (!isCoordinate(row) || !isCoordinate(column) || typeof value !== 'string') {
      invalidRecovery('セルの座標または値を確認してください。')
    }
    const key = makeCellKey(row, column)
    if (doc.cellData.has(key)) invalidRecovery('同じ座標に複数のセルがあります。')
    doc.cellData.set(key, value)
  }
  return { doc, failure: restoredFailure }
}
