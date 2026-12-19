import { makeCellKey } from '../core/cell-map'
import {
  readYtlBytes,
  writeYtlBytes,
  type YtlEncoding,
  type YtlEol,
  type YtlFileSettings,
} from '../core/io/ytl-bytes'
import { createSheet, type Sheet, type SpecElement } from '../core/models/sheet'

export type YtlDocument = {
  name: string
  settings: YtlFileSettings
  cellData: Map<string, string>
}

const DEFAULT_FILE_NAME = 'untitled.ytl'
const YTL_EXTENSION = /\.ytl$/i
const BARE_YTL_EXTENSION = /^\.ytl$/i
const PATH_SEPARATOR = /[/\\]/
const CELL_KEY_PATTERN = /^(0|[1-9]\d*)-(0|[1-9]\d*)$/

function validateFileNameBase(rawName: string): string {
  const name = rawName.trim()
  if (name.length === 0 || BARE_YTL_EXTENSION.test(name)) {
    throw new Error('ファイル名を指定してください')
  }
  if (PATH_SEPARATOR.test(name) || name === '.' || name === '..') {
    throw new Error('ファイル名にパス区切り文字は使用できません')
  }
  return name
}

function validateOpenFileName(rawName: string): string {
  const name = validateFileNameBase(rawName)
  if (!YTL_EXTENSION.test(name)) {
    throw new Error('.ytl ファイルを選択してください')
  }
  return name
}

function normalizeDownloadFileName(rawName: string): string {
  const name = validateFileNameBase(rawName)
  return YTL_EXTENSION.test(name) ? name : `${name}.ytl`
}

function parseCellKey(key: string): { row: number; column: number } {
  const match = CELL_KEY_PATTERN.exec(key)
  if (!match) {
    throw new Error(`不正なセル座標キーです: ${key}`)
  }
  const row = Number(match[1])
  const column = Number(match[2])
  if (!Number.isSafeInteger(row + 1) || !Number.isSafeInteger(column + 1)) {
    throw new Error(`セル座標が安全な整数の範囲を超えています: ${key}`)
  }
  return { row, column }
}

function sheetToCellData(sheet: Sheet): Map<string, string> {
  const cellData = new Map<string, string>()
  for (const element of sheet.elements) {
    if (element.value === '') continue
    cellData.set(makeCellKey(element.placement.row, element.placement.column), element.value)
  }
  return cellData
}

function cellDataToSheet(cellData: ReadonlyMap<string, string>): Sheet {
  const elements: SpecElement[] = []
  for (const [key, value] of cellData) {
    const placement = parseCellKey(key)
    if (value === '') continue
    elements.push({ value, attributes: {}, placement })
  }
  return createSheet(elements)
}

export function newYtlDocument(): YtlDocument {
  return {
    name: DEFAULT_FILE_NAME,
    settings: {
      encoding: 'utf-8',
      bom: false,
      eol: 'lf',
      finalNewline: true,
    },
    cellData: new Map<string, string>(),
  }
}

export const TEST_SPEC_TEMPLATE_HEADERS = [
  'ID',
  'テスト項目',
  '操作手順',
  '期待結果',
] as const

export function newTestSpecTemplateDocument(): YtlDocument {
  const doc = newYtlDocument()
  TEST_SPEC_TEMPLATE_HEADERS.forEach((header, column) => {
    doc.cellData.set(makeCellKey(0, column), header)
  })
  return doc
}

export async function openYtlFile(
  file: { name: string; arrayBuffer(): Promise<ArrayBuffer> } | null,
  encoding?: YtlEncoding,
  mixedEolChoice?: YtlEol,
): Promise<YtlDocument | null> {
  if (file === null) {
    return null
  }
  const name = validateOpenFileName(file.name)
  const buffer = await file.arrayBuffer()
  const { sheet, settings } = readYtlBytes(new Uint8Array(buffer), encoding, mixedEolChoice)
  return {
    name,
    settings: { ...settings },
    cellData: sheetToCellData(sheet),
  }
}

export function prepareYtlDownload(
  doc: YtlDocument,
): { name: string; bytes: Uint8Array } {
  const name = normalizeDownloadFileName(doc.name)
  const sheet = cellDataToSheet(doc.cellData)
  const bytes = writeYtlBytes(sheet, doc.settings)
  return { name, bytes }
}
