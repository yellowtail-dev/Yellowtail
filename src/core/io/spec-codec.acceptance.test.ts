import { describe, expect, it } from 'vitest'
import { validateSheetAttributes } from '../models/attribute-dictionary'
import { createSheet, type Sheet } from '../models/sheet'
import {
  isSpecCodecError,
  SpecCodecError,
  SpecParseError,
  SpecSerializeError,
  type SpecCodec,
} from './spec-codec'
import { createFakeSpecCodec } from './testing/fake-spec-codec'

function createSampleSheet(): Sheet {
  const base = createSheet([
    {
      id: 'item-1',
      value: 'クロワッサン',
      attributes: { category: '焼き菓子' },
      placement: { row: 0, column: 0 },
    },
    {
      value: '280円',
      attributes: { unit: 'JPY' },
      placement: { row: 0, column: 1 },
    },
  ])

  return {
    ...base,
    attributeImports: [{ dictionary: 'bakery-common', attributes: ['category', 'unit', 'required'] }],
    tables: [
      {
        id: 'menu',
        fields: [{ id: 'name', attributes: { required: 'true' }, headerElementId: 'item-1' }],
        records: [{ id: 'R1', cells: { name: 'item-1' } }],
        recordIdField: 'name',
      },
    ],
  }
}

function captureThrownError(action: () => unknown): unknown {
  try {
    action()
  } catch (error) {
    return error
  }
  return undefined
}

describe('Acceptance: SpecCodec 契約とテスト専用 Fake Codec', () => {
  it('Scenario: 既存の Sheet モデルを同期的に文字列へ変換し、同じ Sheet へ復元できる', () => {
    // Given
    const codec: SpecCodec = createFakeSpecCodec()
    const sheet = createSampleSheet()
    expect(validateSheetAttributes(sheet, [{
      id: 'bakery-common',
      attributes: [{ key: 'category' }, { key: 'unit' }, { key: 'required' }],
    }])).toEqual([])

    // When
    const serialized = codec.serialize(sheet)
    const parsed = codec.parse(serialized)

    // Then
    expect(typeof serialized).toBe('string')
    expect(parsed).toEqual(sheet)
    expect(parsed).not.toBe(sheet)
  })

  it('Scenario: 事前に登録されたテキストから同期的に Sheet を読み込める', () => {
    // Given
    const sheet = createSheet([
      { value: '早番', attributes: { role: '開店準備' }, placement: { row: 0, column: 0 } },
    ])
    const codec: SpecCodec = createFakeSpecCodec({
      initialEntries: {
        'shift-plan-v1': sheet,
      },
    })

    // When
    const parsed = codec.parse('shift-plan-v1')

    // Then
    expect(parsed).toEqual(sheet)
  })

  it('別のFake Codecが発行したトークンでは自分のSheetを取得できない', () => {
    const first = createFakeSpecCodec()
    const second = createFakeSpecCodec()
    const firstToken = first.serialize(createSampleSheet())
    const secondToken = second.serialize(createSheet([]))

    expect(() => second.parse(firstToken)).toThrow(SpecParseError)
    expect(() => first.parse(secondToken)).toThrow(SpecParseError)
    expect(first.parse(firstToken)).toEqual(createSampleSheet())
    expect(second.parse(secondToken)).toEqual(createSheet([]))
  })

  it.each(['parse', 'serialize'] as const)('%sフックが直接投げた例外も原因と操作を保持する', (operation) => {
    const cause = new Error('hook failed')
    const fail = () => {
      throw cause
    }
    const codec = createFakeSpecCodec({ failOnParse: fail, failOnSerialize: fail })

    const error = captureThrownError(() =>
      operation === 'parse' ? codec.parse('input') : codec.serialize(createSampleSheet()),
    )

    expect(error).toBeInstanceOf(operation === 'parse' ? SpecParseError : SpecSerializeError)
    expect(error).toMatchObject({ operation, message: cause.message })
    if (isSpecCodecError(error)) expect(error.cause).toBe(cause)
  })

  it('Scenario: parse の失敗は parse 由来と識別できる型付き例外になる', () => {
    // Given
    const codec: SpecCodec = createFakeSpecCodec()

    // When
    const thrown = captureThrownError(() => codec.parse('unregistered-spec-text'))

    // Then
    expect(thrown).toBeInstanceOf(Error)
    expect(thrown).toBeInstanceOf(SpecCodecError)
    expect(thrown).toBeInstanceOf(SpecParseError)
    expect(thrown).not.toBeInstanceOf(SpecSerializeError)
    expect(isSpecCodecError(thrown)).toBe(true)
    if (isSpecCodecError(thrown)) {
      expect(thrown.operation).toBe('parse')
      expect(thrown.name).toBe('SpecParseError')
    }
  })

  it('Scenario: serialize の失敗は serialize 由来と識別できる型付き例外になる', () => {
    // Given
    const rootCause = new Error('unsupported sheet state')
    const codec: SpecCodec = createFakeSpecCodec({
      failOnSerialize: () => rootCause,
    })
    const sheet = createSampleSheet()

    // When
    const thrown = captureThrownError(() => codec.serialize(sheet))

    // Then
    expect(thrown).toBeInstanceOf(Error)
    expect(thrown).toBeInstanceOf(SpecCodecError)
    expect(thrown).toBeInstanceOf(SpecSerializeError)
    expect(thrown).not.toBeInstanceOf(SpecParseError)
    expect(isSpecCodecError(thrown)).toBe(true)
    if (isSpecCodecError(thrown)) {
      expect(thrown.operation).toBe('serialize')
      expect(thrown.name).toBe('SpecSerializeError')
      expect(thrown.cause).toBe(rootCause)
    }
  })
})
