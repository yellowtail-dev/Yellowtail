import { describe, expect, it } from 'vitest'
import { createProject, resolveSheet, type ProjectSheet } from './project'
import { createSheet } from './sheet'

const root = 'example-project'
const login = createSheet([{ value: 'Login', attributes: {}, placement: { row: 0, column: 0 } }])
const profile = createSheet([{ value: 'Profile', attributes: {}, placement: { row: 0, column: 0 } }])

function projectWith(sheets: readonly ProjectSheet[]) {
  const result = createProject({ root, sheets })
  if (!result.ok) throw new Error(`Valid Project registration failed: ${result.reason}`)
  return result.project
}

describe('ProjectのSheet登録と相対パス解決', () => {
  it('Project rootを保持し、複数のSheetを相対パスで取得できる', () => {
    const project = projectWith([
      { path: 'login.spec', sheet: login },
      { path: 'specs/profile.spec', sheet: profile },
    ])

    expect(project.root).toBe(root)
    expect(resolveSheet(project, 'login.spec')).toMatchObject({ ok: true, sheet: login })
    expect(resolveSheet(project, 'specs/profile.spec')).toMatchObject({ ok: true, sheet: profile })
  })

  it('登録と検索の双方で先頭の ./ を取り除く', () => {
    const project = projectWith([{ path: './specs/profile.spec', sheet: profile }])

    expect(resolveSheet(project, 'specs/profile.spec')).toMatchObject({ ok: true, sheet: profile })
    expect(resolveSheet(project, './specs/profile.spec')).toMatchObject({ ok: true, sheet: profile })
  })

  it('正規化したパスが同じSheetの登録を重複として拒否する', () => {
    const result = createProject({
      root,
      sheets: [
        { path: 'specs/profile.spec', sheet: profile },
        { path: './specs/profile.spec', sheet: login },
      ],
    })

    expect(result).toMatchObject({ ok: false, reason: 'duplicate-path' })
  })

  it('パスの大文字と小文字を区別する', () => {
    const project = projectWith([
      { path: 'login.spec', sheet: login },
      { path: 'Login.spec', sheet: profile },
    ])

    expect(resolveSheet(project, 'login.spec')).toMatchObject({ ok: true, sheet: login })
    expect(resolveSheet(project, 'Login.spec')).toMatchObject({ ok: true, sheet: profile })
  })

  const invalidPaths = [
    '',
    './',
    '/specs/login.spec',
    'C:/specs/login.spec',
    'C:login.spec',
    'specs\\login.spec',
    '../outside.spec',
    'specs/../login.spec',
  ]

  it.each(invalidPaths)('不正な登録パス %j を拒否する', (path) => {
    expect(createProject({ root, sheets: [{ path, sheet: login }] }))
      .toMatchObject({ ok: false, reason: 'invalid-path' })
  })

  it.each(invalidPaths)('不正な検索パス %j を未登録と区別する', (path) => {
    const project = projectWith([{ path: 'login.spec', sheet: login }])

    expect(resolveSheet(project, path)).toMatchObject({ ok: false, reason: 'invalid-path' })
  })

  it('有効な未登録パスを区別し、拡張子を補完しない', () => {
    const project = projectWith([{ path: 'login.spec', sheet: login }])

    expect(resolveSheet(project, 'specs/missing.spec')).toMatchObject({ ok: false, reason: 'not-found' })
    expect(resolveSheet(project, 'login')).toMatchObject({ ok: false, reason: 'not-found' })
  })
})
