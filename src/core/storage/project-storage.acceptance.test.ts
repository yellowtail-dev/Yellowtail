import { describe, expect, it } from 'vitest'
import { MemoryStorageAdapter, type ProjectStorage } from './project-storage'

describe('Acceptance: Project単位のメモリストレージ', () => {
  it('複数のファイルを保持し、同じパスへの再保存で対象だけを更新する', async () => {
    const storage: ProjectStorage = new MemoryStorageAdapter()
    await storage.writeText('specs/profile.spec', 'プロフィール')
    await storage.writeText('login.spec', '初版')
    await storage.writeText('login.spec', '改訂版')

    expect(await storage.listFiles()).toEqual(['login.spec', 'specs/profile.spec'])
    expect(await storage.readText('login.spec')).toBe('改訂版')
    expect(await storage.readText('specs/profile.spec')).toBe('プロフィール')
  })

  it('空ファイルと未登録を区別し、別のProjectに内容を共有しない', async () => {
    const storage = new MemoryStorageAdapter()
    await storage.writeText('empty.spec', '')

    expect(await storage.readText('empty.spec')).toBe('')
    expect(await new MemoryStorageAdapter().readText('empty.spec')).toBeUndefined()
  })

  it('相対パスを正規化し、範囲外の読み書きを拒否する', async () => {
    const storage = new MemoryStorageAdapter()
    await storage.writeText('./login.spec', '初版')
    expect(await storage.readText('login.spec')).toBe('初版')
    expect(await storage.readText('./login.spec')).toBe('初版')
    await expect(storage.writeText('../file', '')).rejects.toThrow(RangeError)
    await expect(storage.readText('/file')).rejects.toThrow(RangeError)
    expect(await storage.listFiles()).toEqual(['login.spec'])
  })
})
