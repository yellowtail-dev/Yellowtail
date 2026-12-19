import { describe, expect, it } from 'vitest'
import { createSheet, type Sheet } from '../models/sheet'
import {
  isSpecCodecError,
  SpecCodecError,
  SpecParseError,
  SpecSerializeError,
} from './spec-codec'
import { createFakeSpecCodec } from './testing/fake-spec-codec'

describe('SpecCodecError と型ガード', () => {
  it('基底の SpecCodecError は operation・message・cause を保持する', () => {
    const cause = new Error('root cause')
    const error = new SpecCodecError('parse', 'failed to parse', { cause })

    expect(error).toBeInstanceOf(Error)
    expect(error).toBeInstanceOf(SpecCodecError)
    expect(error.name).toBe('SpecCodecError')
    expect(error.operation).toBe('parse')
    expect(error.message).toBe('failed to parse')
    expect(error.cause).toBe(cause)
    expect(isSpecCodecError(error)).toBe(true)
  })

  it('SpecParseError と SpecSerializeError は互いに区別できる', () => {
    const parseError = new SpecParseError('invalid syntax')
    const serializeError = new SpecSerializeError('invalid sheet')

    expect(parseError).toBeInstanceOf(SpecCodecError)
    expect(parseError).toBeInstanceOf(SpecParseError)
    expect(parseError).not.toBeInstanceOf(SpecSerializeError)
    expect(parseError.operation).toBe('parse')
    expect(parseError.name).toBe('SpecParseError')

    expect(serializeError).toBeInstanceOf(SpecCodecError)
    expect(serializeError).toBeInstanceOf(SpecSerializeError)
    expect(serializeError).not.toBeInstanceOf(SpecParseError)
    expect(serializeError.operation).toBe('serialize')
    expect(serializeError.name).toBe('SpecSerializeError')
  })

  it('isSpecCodecError は SpecCodecError 以外の値を false と判定する', () => {
    expect(isSpecCodecError(new Error('generic'))).toBe(false)
    expect(isSpecCodecError({ operation: 'parse', message: 'fake' })).toBe(false)
    expect(isSpecCodecError('parse error')).toBe(false)
    expect(isSpecCodecError(null)).toBe(false)
    expect(isSpecCodecError(undefined)).toBe(false)
  })
})

describe('createFakeSpecCodec（テスト専用 Fake Codec の境界条件）', () => {
  it('空の Sheet を往復変換でき、複数回 serialize しても互いに上書きしない', () => {
    const codec = createFakeSpecCodec()
    const emptySheet = createSheet([])
    const nonEmptySheet = createSheet([
      { value: 'A', attributes: {}, placement: { row: 0, column: 0 } },
    ])

    const emptyToken = codec.serialize(emptySheet)
    const nonEmptyToken = codec.serialize(nonEmptySheet)

    expect(emptyToken).not.toBe(nonEmptyToken)
    expect(codec.parse(emptyToken)).toEqual(emptySheet)
    expect(codec.parse(nonEmptyToken)).toEqual(nonEmptySheet)
  })

  it('initialEntries に登録した旧形式のトークンを上書きしない', () => {
    const initialSheet = createSheet([
      { value: 'initial', attributes: {}, placement: { row: 0, column: 0 } },
    ])
    const newSheet = createSheet([
      { value: 'new', attributes: {}, placement: { row: 1, column: 0 } },
    ])
    const codec = createFakeSpecCodec({
      initialEntries: {
        'fake-spec:1': initialSheet,
      },
    })

    const token = codec.serialize(newSheet)

    expect(token).not.toBe('fake-spec:1')
    expect(codec.parse('fake-spec:1')).toEqual(initialSheet)
    expect(codec.parse(token)).toEqual(newSheet)
  })

  it('serialize 後の元データ変更や parse 後の戻り値変更が保存状態に影響しない', () => {
    const codec = createFakeSpecCodec()
    const sheet: Sheet = {
      attributeImports: [{ dictionary: 'dict', attributes: ['k1'] }],
      elements: [
        {
          id: 'e1',
          value: 'before',
          attributes: { k1: 'v1' },
          placement: { row: 0, column: 0 },
        },
      ],
      tables: [
        {
          id: 't1',
          fields: [{ id: 'f1', attributes: { k1: 'v1' }, headerElementId: 'e1' }],
          records: [{ id: 'r1', cells: { f1: 'e1' } }],
        },
      ],
    }

    const token = codec.serialize(sheet)
    sheet.elements[0].value = 'mutated-source'
    sheet.elements[0].attributes.k1 = 'mutated'
    sheet.elements[0].placement.row = 99
    if (sheet.attributeImports && Array.isArray(sheet.attributeImports[0].attributes)) {
      sheet.attributeImports[0].attributes.push('k2')
    }
    if (sheet.tables) {
      sheet.tables[0].records[0].cells.f1 = 'mutated'
    }

    const firstParsed = codec.parse(token)
    expect(firstParsed.elements[0].value).toBe('before')
    expect(firstParsed.elements[0].attributes).toEqual({ k1: 'v1' })
    expect(firstParsed.elements[0].placement).toEqual({ row: 0, column: 0 })
    expect(firstParsed.attributeImports).toEqual([{ dictionary: 'dict', attributes: ['k1'] }])
    expect(firstParsed.tables?.[0].records[0].cells).toEqual({ f1: 'e1' })

    firstParsed.elements[0].value = 'mutated-parsed'
    const secondParsed = codec.parse(token)
    expect(secondParsed.elements[0].value).toBe('before')
  })

  it('failOnParse / failOnSerialize で文字列メッセージと Error の両方を型付き例外へ変換する', () => {
    const cause = new Error('boom')
    const codec = createFakeSpecCodec({
      failOnParse: (text) => (text === 'err' ? cause : text === 'msg' ? 'parse failed' : undefined),
      failOnSerialize: (sheet) =>
        sheet.elements.length === 0 ? 'empty not allowed' : undefined,
    })

    expect(() => codec.parse('msg')).toThrow(SpecParseError)
    try {
      codec.parse('err')
      expect.unreachable('SpecParseError should have been thrown')
    } catch (error) {
      expect(error).toBeInstanceOf(SpecParseError)
      if (isSpecCodecError(error)) {
        expect(error.operation).toBe('parse')
        expect(error.message).toBe('boom')
        expect(error.cause).toBe(cause)
      }
    }

    expect(() => codec.serialize(createSheet([]))).toThrow(SpecSerializeError)
  })

  it('Object.prototype のプロパティ名を入力しても未登録として SpecParseError を送出する', () => {
    const codec = createFakeSpecCodec()

    expect(() => codec.parse('toString')).toThrow(SpecParseError)
    expect(() => codec.parse('constructor')).toThrow(SpecParseError)
  })

  it('文字列に変換できない値が投げられても元の値をcauseに保持する', () => {
    const cause = Object.create(null)
    const codec = createFakeSpecCodec({
      failOnParse: () => {
        throw cause
      },
    })

    try {
      codec.parse('input')
      expect.unreachable('SpecParseError should have been thrown')
    } catch (error) {
      expect(error).toBeInstanceOf(SpecParseError)
      if (error instanceof SpecParseError) expect(error.cause).toBe(cause)
    }
  })
})
