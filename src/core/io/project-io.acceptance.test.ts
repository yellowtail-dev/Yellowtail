import { describe, expect, it, vi } from 'vitest'
import { createProject } from '../models/project'
import { createSheet } from '../models/sheet'
import { MemoryStorageAdapter } from '../storage/project-storage'
import { loadProject, saveSheet } from './project-io'
import { SpecParseError, SpecSerializeError } from './spec-codec'
import { createFakeSpecCodec } from './testing/fake-spec-codec'

const login = createSheet([{ value: 'Login', attributes: {}, placement: { row: 0, column: 0 } }])
const profile = createSheet([{ value: 'Profile', attributes: {}, placement: { row: 1, column: 0 } }])
const sheets = [
  { path: 'login.spec', sheet: login },
  { path: 'specs/profile.spec', sheet: profile },
]

function setup() {
  const result = createProject({ root: 'demo', sheets })
  if (!result.ok) throw new Error(result.reason)
  const storage = new MemoryStorageAdapter()
  const codec = createFakeSpecCodec({ initialEntries: { login, profile } })
  return { project: result.project, storage, codec }
}

describe('Acceptance: Project内のSheetの保存・探索・読み込み', () => {
  it('登録した複数のSheetを保存し、.specファイルだけを別のProjectに読み戻す', async () => {
    const io = setup()
    await io.storage.writeText('notes.spec.bak', 'メモ')
    expect(await saveSheet(io.project, './login.spec', io)).toEqual({ ok: true })
    expect(await saveSheet(io.project, 'specs/profile.spec', io)).toEqual({ ok: true })

    const loaded = await loadProject('demo', io)

    expect(loaded).toEqual({ ok: true, project: io.project })
    expect(await io.storage.listFiles()).toEqual(['login.spec', 'notes.spec.bak', 'specs/profile.spec'])
  })

  it('不正なパスと未登録のパスは書き込み前に区別する', async () => {
    const io = setup()
    const serialize = vi.spyOn(io.codec, 'serialize')
    expect(await saveSheet(io.project, '../outside.spec', io)).toMatchObject({ ok: false, reason: 'invalid-path' })
    expect(await saveSheet(io.project, 'other.spec', io)).toMatchObject({ ok: false, reason: 'not-found' })
    expect(serialize).not.toHaveBeenCalled()
    expect(await io.storage.listFiles()).toEqual([])
  })

  it('一覧に含まれるProject外のパスは読み込まない', async () => {
    const io = setup()
    vi.spyOn(io.storage, 'listFiles').mockResolvedValue(['../outside.spec'])
    const read = vi.spyOn(io.storage, 'readText')
    expect(await loadProject('demo', io)).toEqual({ ok: false, reason: 'invalid-path', path: '../outside.spec' })
    expect(read).not.toHaveBeenCalled()
  })

  it('正規化すると重複するファイルがあればProjectの作成を拒否する', async () => {
    const io = setup()
    await io.storage.writeText('login.spec', 'login')
    vi.spyOn(io.storage, 'listFiles').mockResolvedValue(['./login.spec', 'login.spec'])
    const read = vi.spyOn(io.storage, 'readText')
    expect(await loadProject('demo', io)).toEqual({ ok: false, reason: 'duplicate-path', path: 'login.spec' })
    expect(read).not.toHaveBeenCalled()
  })

  it('一覧のパスを全件検証してから読み込みを開始する', async () => {
    const io = setup()
    vi.spyOn(io.storage, 'listFiles').mockResolvedValue(['login.spec', '../outside.spec'])
    const read = vi.spyOn(io.storage, 'readText')
    expect(await loadProject('demo', io)).toEqual({ ok: false, reason: 'invalid-path', path: '../outside.spec' })
    expect(read).not.toHaveBeenCalled()
  })

  it('一覧の表記が異なってもストレージには読み書きとも同じ正規化パスを渡す', async () => {
    const files = new Map([['login.spec', 'login']])
    const storage = {
      async listFiles() {
        return ['././login.spec']
      },
      async readText(path: string) {
        return files.get(path)
      },
      async writeText(path: string, text: string) {
        files.set(path, text)
      },
    }
    const io = { storage, codec: setup().codec }
    const loaded = await loadProject('demo', io)
    if (!loaded.ok) throw new Error(loaded.reason)

    expect(await saveSheet(loaded.project, './login.spec', io)).toEqual({ ok: true })
    expect([...files.keys()]).toEqual(['login.spec'])
    expect(await loadProject('demo', io)).toEqual(loaded)
  })

  it('先頭に ./ があるファイルも再保存で重複しない', async () => {
    const io = setup()
    await io.storage.writeText('./login.spec', 'login')
    const loaded = await loadProject('demo', io)
    if (!loaded.ok) throw new Error(loaded.reason)
    expect(await saveSheet(loaded.project, 'login.spec', io)).toEqual({ ok: true })
    expect(await io.storage.listFiles()).toEqual(['login.spec'])
  })

  it('拡張子が.spec以外の登録先には上書きしない', async () => {
    const io = setup()
    const result = createProject({ root: 'demo', sheets: [{ path: 'memo.txt', sheet: login }] })
    if (!result.ok) throw new Error(result.reason)
    expect(await saveSheet(result.project, 'memo.txt', io)).toMatchObject({ ok: false, reason: 'invalid-path' })
    expect(await io.storage.listFiles()).toEqual([])
  })

  it('未登録でも.spec以外の保存先は不正パスとして扱う', async () => {
    const io = setup()
    expect(await saveSheet(io.project, 'memo.txt', io))
      .toEqual({ ok: false, reason: 'invalid-path', path: 'memo.txt' })
    expect(await io.storage.listFiles()).toEqual([])
  })

  it('一覧の取得失敗、探索後のファイル消失、読み取り失敗を区別する', async () => {
    const io = setup()
    vi.spyOn(io.storage, 'listFiles').mockRejectedValueOnce(new Error('list')).mockResolvedValue(['lost.spec'])
    expect(await loadProject('demo', io)).toMatchObject({ ok: false, reason: 'list-failed' })
    expect(await loadProject('demo', io)).toEqual({ ok: false, reason: 'not-found', path: 'lost.spec' })
    vi.spyOn(io.storage, 'readText').mockRejectedValueOnce(new Error('read'))
    expect(await loadProject('demo', io)).toMatchObject({ ok: false, reason: 'read-failed', path: 'lost.spec' })
  })

  it('保存先の書き込み失敗を返す', async () => {
    const io = setup()
    vi.spyOn(io.storage, 'writeText').mockRejectedValueOnce(new Error('write'))
    expect(await saveSheet(io.project, 'login.spec', io))
      .toMatchObject({ ok: false, reason: 'write-failed', path: 'login.spec' })
  })

  it('空のファイルもCodecに渡し、変換失敗時は部分的なProjectを返さない', async () => {
    const io = setup()
    await io.storage.writeText('login.spec', 'login')
    await io.storage.writeText('specs/profile.spec', '')
    expect(await loadProject('demo', io)).toEqual({
      ok: false, reason: 'codec-failed', path: 'specs/profile.spec', cause: expect.any(SpecParseError),
    })
  })

  it('書き出し時の変換失敗を区別し、既存ファイルを保持する', async () => {
    const io = setup()
    await io.storage.writeText('login.spec', '以前の内容')
    io.codec = createFakeSpecCodec({ failOnSerialize: () => '変換不可' })
    expect(await saveSheet(io.project, './login.spec', io)).toEqual({
      ok: false, reason: 'codec-failed', path: 'login.spec', cause: expect.any(SpecSerializeError),
    })
    expect(await io.storage.readText('login.spec')).toBe('以前の内容')
  })
})

function delayWrite(storage: MemoryStorageAdapter, position: number) {
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  const write = storage.writeText.bind(storage)
  let count = 0
  const writes = vi.spyOn(storage, 'writeText').mockImplementation(async (path, text) => {
    count += 1
    if (count === position) await blocked
    await write(path, text)
  })
  return { writes, release }
}

describe('Acceptance: 同じファイルへの非同期保存', () => {
  it('保留中の保存がなければ直後のメモリ読み取りより先に書き込みを開始する', async () => {
    const io = setup()
    await saveSheet(io.project, 'login.spec', io)
    const updated = createProject({ root: 'demo', sheets: [{ path: 'login.spec', sheet: profile }] })
    if (!updated.ok) throw new Error(updated.reason)
    const saving = saveSheet(updated.project, 'login.spec', io)
    const reading = io.storage.readText('login.spec')

    expect(await saving).toEqual({ ok: true })
    const text = await reading
    if (text === undefined) throw new Error('login.spec not found')
    expect(io.codec.parse(text)).toEqual(profile)
  })

  it('最初の保存が遅れても同じパスは呼び出し順に書き、別のパスと別ストレージは待たせない', async () => {
    const io = setup()
    const other = setup()
    const updated = createProject({ root: 'demo', sheets: [{ path: 'login.spec', sheet: profile }] })
    if (!updated.ok) throw new Error(updated.reason)
    const { writes, release } = delayWrite(io.storage, 1)

    const first = saveSheet(io.project, 'login.spec', io)
    const second = saveSheet(updated.project, './login.spec', { ...io })
    try {
      expect(await saveSheet(io.project, 'specs/profile.spec', io)).toEqual({ ok: true })
      expect(await saveSheet(other.project, 'login.spec', other)).toEqual({ ok: true })
      expect(writes.mock.calls.map(([path]) => path)).toEqual(['login.spec', 'specs/profile.spec'])
    } finally {
      release()
    }

    expect(await Promise.all([first, second])).toEqual([{ ok: true }, { ok: true }])
    const loaded = await loadProject('demo', io)
    if (!loaded.ok) throw new Error(loaded.reason)
    expect(loaded.project.sheets.get('login.spec')).toEqual(profile)
  })

  it('先行する書き込みの失敗を後続の保存に引き継がない', async () => {
    const io = setup()
    const cause = new Error('write')
    vi.spyOn(io.storage, 'writeText').mockRejectedValueOnce(cause)
    const first = saveSheet(io.project, './login.spec', io)
    const retry = saveSheet(io.project, 'login.spec', io)

    expect(await first).toEqual({ ok: false, reason: 'write-failed', path: 'login.spec', cause })
    expect(await retry).toEqual({ ok: true })
    expect(await io.storage.listFiles()).toEqual(['login.spec'])
  })

  it('1件目の完了後も、実行中の2件目を3件目が追い越さない', async () => {
    const io = setup()
    const { writes, release } = delayWrite(io.storage, 2)
    const first = saveSheet(io.project, 'login.spec', io)
    const second = saveSheet(io.project, 'login.spec', io)
    await first
    const third = saveSheet(io.project, 'login.spec', io)
    try {
      await saveSheet(io.project, 'specs/profile.spec', io)
      expect(writes.mock.calls.map(([path]) => path)).toEqual(['login.spec', 'login.spec', 'specs/profile.spec'])
    } finally {
      release()
    }
    expect(await Promise.all([second, third])).toEqual([{ ok: true }, { ok: true }])
  })
})
