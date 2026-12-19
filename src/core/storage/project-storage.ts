import { normalizeSheetPath } from '../models/project'

/**
 * 1つのProjectを基準とする相対パスでテキストを扱う。
 * Project I/O は一覧の先頭の ./ を取り除き、読み書きに同じ正規化済みパスを渡す。
 * Adapter は一覧の各ファイルにこのパスでアクセスできるようにする。
 */
export interface ProjectStorage {
  listFiles(): Promise<readonly string[]>
  /** 未登録のときだけ undefined を返し、読み取り失敗は例外で伝える。 */
  readText(path: string): Promise<string | undefined>
  writeText(path: string, content: string): Promise<void>
}

function storageKey(path: string): string {
  const normalized = normalizeSheetPath(path)
  if (normalized === undefined) throw new RangeError(path)
  return normalized
}

export class MemoryStorageAdapter implements ProjectStorage {
  private readonly files = new Map<string, string>()

  async listFiles(): Promise<readonly string[]> {
    return [...this.files.keys()].sort()
  }

  async readText(path: string): Promise<string | undefined> {
    return this.files.get(storageKey(path))
  }

  async writeText(path: string, content: string): Promise<void> {
    this.files.set(storageKey(path), content)
  }
}
