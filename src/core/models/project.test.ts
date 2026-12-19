import { describe, expect, it } from 'vitest'
import {
  createProject,
  normalizeSheetPath,
  resolveSheet,
  type Project,
  type ProjectSettings,
} from './project'
import { createSheet } from './sheet'

const breadMenuSheet = createSheet([
  { value: 'クロワッサン', attributes: { category: '焼き菓子' }, placement: { row: 0, column: 0 } },
  { value: '280円', attributes: { unit: 'JPY' }, placement: { row: 0, column: 1 } },
])

const shiftScheduleSheet = createSheet([
  { value: '早番', attributes: { role: '開店準備' }, placement: { row: 0, column: 0 } },
])

function createBakeryProject(settings?: ProjectSettings): Project {
  const result = createProject({
    root: 'bakery-operations',
    settings,
    sheets: [
      { path: 'menu/bread.spec', sheet: breadMenuSheet },
      { path: './schedule/shift.spec', sheet: shiftScheduleSheet },
    ],
  })
  if (!result.ok) {
    throw new Error(`Unexpected project creation failure: ${result.reason} (${result.path})`)
  }
  return result.project
}

describe('normalizeSheetPath', () => {
  it('有効な相対パスを正規化し、先頭の ./ を繰り返し取り除く', () => {
    expect(normalizeSheetPath('menu/bread.spec')).toBe('menu/bread.spec')
    expect(normalizeSheetPath('./menu/bread.spec')).toBe('menu/bread.spec')
    expect(normalizeSheetPath('././menu/bread.spec')).toBe('menu/bread.spec')
    expect(normalizeSheetPath('notes/v1..v2.spec')).toBe('notes/v1..v2.spec')
    expect(normalizeSheetPath('notes/.draft.spec')).toBe('notes/.draft.spec')
  })

  it.each([
    '',
    '.',
    './',
    './.',
    '././',
    '/menu/bread.spec',
    './/menu/bread.spec',
    'menu//bread.spec',
    'menu/bread.spec/',
    'menu/./bread.spec',
    'menu/..',
    '../outside.spec',
    'menu/../bread.spec',
    'd:/menu/bread.spec',
    'C:menu.spec',
    './C:menu.spec',
    'menu\\bread.spec',
  ])('不正なパス %j を拒否する', (path) => {
    expect(normalizeSheetPath(path)).toBeUndefined()
  })
})

describe('Projectモデル（QA以外の汎用サンプルと境界条件）', () => {
  it('店舗運営などのQA以外の用途でもProjectとSheetを扱える', () => {
    const project = createBakeryProject({ defaultLocale: 'ja-JP' })

    expect(project.root).toBe('bakery-operations')
    expect(project.settings).toEqual({ defaultLocale: 'ja-JP' })
    expect([...project.sheets.keys()]).toEqual(['menu/bread.spec', 'schedule/shift.spec'])

    expect(resolveSheet(project, 'menu/bread.spec')).toEqual({
      ok: true,
      path: 'menu/bread.spec',
      sheet: breadMenuSheet,
    })
    expect(resolveSheet(project, '././schedule/shift.spec')).toEqual({
      ok: true,
      path: 'schedule/shift.spec',
      sheet: shiftScheduleSheet,
    })
  })

  it('settingsを省略した場合は空のオブジェクトになり、入力オブジェクトの変更に影響されない', () => {
    const withoutSettings = createBakeryProject()
    expect(withoutSettings.settings).toEqual({})

    const mutableSettings: Record<string, unknown> = { locale: 'ja' }
    const withSettings = createBakeryProject(mutableSettings)
    mutableSettings.locale = 'en'
    expect(withSettings.settings).toEqual({ locale: 'ja' })
  })

  it('Sheetが0件の空Projectを作成できる', () => {
    const result = createProject({ root: 'empty-project', sheets: [] })
    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.project.sheets.size).toBe(0)
    expect(resolveSheet(result.project, 'index.spec')).toEqual({
      ok: false,
      reason: 'not-found',
      path: 'index.spec',
    })
  })

  it('不正パスと重複パスで対象パスを結果に含める', () => {
    expect(
      createProject({
        root: 'bakery-operations',
        sheets: [{ path: 'menu//bread.spec', sheet: breadMenuSheet }],
      }),
    ).toEqual({
      ok: false,
      reason: 'invalid-path',
      path: 'menu//bread.spec',
    })

    expect(
      createProject({
        root: 'bakery-operations',
        sheets: [
          { path: './menu/bread.spec', sheet: breadMenuSheet },
          { path: 'menu/bread.spec', sheet: shiftScheduleSheet },
        ],
      }),
    ).toEqual({
      ok: false,
      reason: 'duplicate-path',
      path: 'menu/bread.spec',
    })
  })

  it('未登録検索や不正検索で対象パスを返し、Object.prototypeのプロパティ名と衝突しない', () => {
    const project = createBakeryProject()

    expect(resolveSheet(project, './menu/missing.spec')).toEqual({
      ok: false,
      reason: 'not-found',
      path: 'menu/missing.spec',
    })
    expect(resolveSheet(project, 'toString')).toEqual({
      ok: false,
      reason: 'not-found',
      path: 'toString',
    })
    expect(resolveSheet(project, 'constructor')).toEqual({
      ok: false,
      reason: 'not-found',
      path: 'constructor',
    })
    expect(resolveSheet(project, 'menu/./bread.spec')).toEqual({
      ok: false,
      reason: 'invalid-path',
      path: 'menu/./bread.spec',
    })
  })
})
