import { describe, expect, it } from 'vitest'
import {
  resolveAttributeImports,
  validateSheetAttributes,
  type AttributeDictionary,
} from './attribute-dictionary'
import { createSheet, type Sheet } from './sheet'

const qa: AttributeDictionary = {
  id: 'qa',
  attributes: [
    { key: 'test-result', description: 'QA結果の属性定義' },
    { key: 'evidence' },
    { key: 'expected', description: 'QA期待結果の属性定義' },
  ],
}
const company: AttributeDictionary = {
  id: 'company',
  attributes: [
    { key: 'test-result', description: '会社標準の結果属性定義' },
    { key: 'expected', description: '会社標準の期待結果属性定義' },
  ],
}

describe('Attribute Dictionaryのimport解決', () => {
  it('globのキーを決定的な順序で展開する', () => {
    const { attributes, errors } = resolveAttributeImports([{ dictionary: 'qa', attributes: '*' }], [qa])

    expect(errors).toEqual([])
    expect([...attributes.keys()]).toEqual(['evidence', 'expected', 'test-result'])
  })

  it('globのキーを大文字・小文字を含めてUnicodeコードポイント順で展開する', () => {
    const mixedCase: AttributeDictionary = {
      id: 'mixed',
      attributes: [
        { key: 'status' },
        { key: 'Priority' },
        { key: 'owner' },
        { key: 'Category' },
      ],
    }

    const { attributes, errors } = resolveAttributeImports(
      [{ dictionary: 'mixed', attributes: '*' }],
      [mixedCase],
    )

    expect(errors).toEqual([])
    expect([...attributes.keys()]).toEqual(['Category', 'Priority', 'owner', 'status'])
  })

  it('後のglobが前のglobを上書きする', () => {
    const { attributes } = resolveAttributeImports(
      [
        { dictionary: 'qa', attributes: '*' },
        { dictionary: 'company', attributes: '*' },
      ],
      [qa, company],
    )

    expect(attributes.get('test-result')?.source).toBe('company')
    expect(attributes.get('evidence')?.source).toBe('qa')
  })

  it('明示importはglobより優先され、後の明示importが前の定義を上書きする', () => {
    const { attributes } = resolveAttributeImports(
      [
        { dictionary: 'qa', attributes: ['expected'] },
        { dictionary: 'company', attributes: ['expected'] },
        { dictionary: 'qa', attributes: '*' },
        { dictionary: 'company', attributes: '*' },
        { dictionary: 'qa', attributes: ['test-result'] },
      ],
      [qa, company],
    )

    expect(attributes.get('test-result')?.definition.description).toBe('QA結果の属性定義')
    expect(attributes.get('expected')?.definition.description).toBe('会社標準の期待結果属性定義')
  })

  it('存在しない辞書と明示importの属性をエラーにする', () => {
    const { errors } = resolveAttributeImports(
      [
        { dictionary: 'missing', attributes: '*' },
        { dictionary: 'qa', attributes: ['severity'] },
      ],
      [qa],
    )

    expect(errors).toEqual([
      { kind: 'unknown-dictionary', dictionary: 'missing' },
      { kind: 'unknown-attribute-import', dictionary: 'qa', key: 'severity' },
    ])
  })

  it('importで定義されていない属性を検証エラーにする', () => {
    const sheet = {
      ...createSheet([
        { value: '正常', attributes: { 'test-result': '合格' }, id: 'a', placement: { row: 0, column: 0 } },
        { value: '', attributes: { severity: '高' }, id: 'b', placement: { row: 0, column: 1 } },
      ]),
      attributeImports: [{ dictionary: 'qa', attributes: ['test-result'] }],
    }

    expect(validateSheetAttributes(sheet, [qa])).toEqual([
      { kind: 'undefined-attribute', key: 'severity', elementId: 'b' },
    ])
  })

  it('Tableの列に定義済み属性と未定義属性があるとき、未定義属性だけがtableId・fieldId付きで報告される', () => {
    const sheet: Sheet = {
      ...createSheet([]),
      attributeImports: [{ dictionary: 'qa', attributes: ['test-result'] }],
      tables: [
        {
          id: 'cases',
          fields: [
            { id: 'result', attributes: { 'test-result': '合格', severity: '高' } },
          ],
          records: [],
        },
      ],
    }

    expect(validateSheetAttributes(sheet, [qa])).toEqual([
      { kind: 'undefined-attribute', key: 'severity', tableId: 'cases', fieldId: 'result' },
    ])
  })

  it('Tableの列が定義済み属性のみのときは検証エラーにならない', () => {
    const sheet: Sheet = {
      ...createSheet([]),
      attributeImports: [{ dictionary: 'qa', attributes: ['test-result', 'evidence'] }],
      tables: [
        {
          id: 'cases',
          fields: [
            { id: 'result', attributes: { 'test-result': '合格' } },
            { id: 'evidence-col', attributes: { evidence: 'スクリーンショット' } },
          ],
          records: [],
        },
      ],
    }

    expect(validateSheetAttributes(sheet, [qa])).toEqual([])
  })

  it('Sheet検証は辞書のimport解決エラーを引き継ぐ', () => {
    const sheet: Sheet = {
      ...createSheet([
        { value: '正常', attributes: { severity: '高' }, id: 'a', placement: { row: 0, column: 0 } },
      ]),
      attributeImports: [
        { dictionary: 'missing', attributes: '*' },
        { dictionary: 'qa', attributes: ['unknown-key'] },
      ],
    }

    expect(validateSheetAttributes(sheet, [qa])).toEqual([
      { kind: 'unknown-dictionary', dictionary: 'missing' },
      { kind: 'unknown-attribute-import', dictionary: 'qa', key: 'unknown-key' },
      { kind: 'undefined-attribute', key: 'severity', elementId: 'a' },
    ])
  })

  it('attributeImportsを省略した属性なしSheetは空のimportとして検証エラーにならない', () => {
    const sheet = createSheet([
      { value: 'メモ', attributes: {}, id: 'note', placement: { row: 0, column: 0 } },
    ])

    expect(validateSheetAttributes(sheet, [qa])).toEqual([])
  })
})
