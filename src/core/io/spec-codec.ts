import type { Sheet } from '../models/sheet'

/**
 * SpecCodec における変換操作の種別。
 * 失敗時に parse 由来か serialize 由来かを識別するために使う。
 */
export type SpecCodecOperation = 'parse' | 'serialize'

export interface SpecCodecErrorOptions {
  readonly cause?: unknown
}

/**
 * SpecCodec の変換失敗を表す基底の型付き例外。
 * `operation` プロパティおよび派生クラスにより parse / serialize の失敗を区別できる。
 */
export class SpecCodecError extends Error {
  readonly operation: SpecCodecOperation

  constructor(
    operation: SpecCodecOperation,
    message: string,
    options?: SpecCodecErrorOptions,
  ) {
    super(message, options)
    this.name = 'SpecCodecError'
    this.operation = operation
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

/** 文字列から Sheet への変換（parse）に失敗したときの型付き例外。 */
export class SpecParseError extends SpecCodecError {
  readonly operation = 'parse' as const

  constructor(message: string, options?: SpecCodecErrorOptions) {
    super('parse', message, options)
    this.name = 'SpecParseError'
  }
}

/** Sheet から文字列への変換（serialize）に失敗したときの型付き例外。 */
export class SpecSerializeError extends SpecCodecError {
  readonly operation = 'serialize' as const

  constructor(message: string, options?: SpecCodecErrorOptions) {
    super('serialize', message, options)
    this.name = 'SpecSerializeError'
  }
}

/** 捕捉した例外が SpecCodecError かどうかを判定する型ガード。 */
export function isSpecCodecError(error: unknown): error is SpecCodecError {
  return error instanceof SpecCodecError
}

/**
 * 既存の Sheet モデルとテキスト表現を相互変換する同期契約。
 * 物理フォーマットやファイル入出力の詳細は各実装に委ねる。
 * 変換に失敗した場合は SpecParseError または SpecSerializeError を送出する。
 */
export interface SpecCodec {
  parse(text: string): Sheet
  serialize(sheet: Sheet): string
}
