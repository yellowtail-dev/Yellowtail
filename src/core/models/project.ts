import type { Sheet } from './sheet'

export interface ProjectSheet {
  readonly path: string
  readonly sheet: Sheet
}

/**
 * Project配下の設定を表す最小限の構造。
 * 具体的な設定項目の拡充は後続の設計で扱う。
 */
export type ProjectSettings = Readonly<Record<string, unknown>>

export interface ProjectInput {
  readonly root: string
  readonly sheets: readonly ProjectSheet[]
  readonly settings?: ProjectSettings
}

/**
 * 複数のSheetを束ねるProjectの最小モデル。
 * 1つの`.spec`相対パスに、ちょうど1つのSheetを対応づける。
 */
export interface Project {
  readonly root: string
  readonly settings: ProjectSettings
  readonly sheets: ReadonlyMap<string, Sheet>
}

export type CreateProjectResult =
  | { readonly ok: true; readonly project: Project }
  | { readonly ok: false; readonly reason: 'invalid-path' | 'duplicate-path'; readonly path: string }

export type ResolveSheetResult =
  | { readonly ok: true; readonly path: string; readonly sheet: Sheet }
  | { readonly ok: false; readonly reason: 'invalid-path' | 'not-found'; readonly path: string }

/**
 * Project root基準の相対パスを正規化し、不正なパスを拒否する。
 *
 * - `/` 区切りの相対パスのみを受け付け、先頭の `./` を取り除く。
 * - 大文字と小文字は区別し、拡張子の補完は行わない。
 * - 空パス、絶対パス、ドライブ指定、バックスラッシュ、空セグメント、`.` / `..` セグメントは拒否する。
 */
export function normalizeSheetPath(path: string): string | undefined {
  if (path.includes('\\')) {
    return undefined
  }

  let normalized = path
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2)
  }

  if (/^[A-Za-z]:/.test(normalized)) {
    return undefined
  }

  const segments = normalized.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return undefined
  }

  return normalized
}

/**
 * Project root・最小設定・Sheet一覧からProjectを構築する。
 * 不正なパスや正規化後に重複するパスがある場合は失敗結果を返す。
 */
export function createProject({ root, sheets, settings = {} }: ProjectInput): CreateProjectResult {
  const registered = new Map<string, Sheet>()

  for (const entry of sheets) {
    const normalizedPath = normalizeSheetPath(entry.path)
    if (normalizedPath === undefined) {
      return { ok: false, reason: 'invalid-path', path: entry.path }
    }
    if (registered.has(normalizedPath)) {
      return { ok: false, reason: 'duplicate-path', path: normalizedPath }
    }
    registered.set(normalizedPath, entry.sheet)
  }

  return {
    ok: true,
    project: {
      root,
      settings: { ...settings },
      sheets: registered,
    },
  }
}

/**
 * Project root基準の相対パスから対応するSheetを解決する。
 */
export function resolveSheet(project: Project, path: string): ResolveSheetResult {
  const normalizedPath = normalizeSheetPath(path)
  if (normalizedPath === undefined) {
    return { ok: false, reason: 'invalid-path', path }
  }

  const sheet = project.sheets.get(normalizedPath)
  if (sheet === undefined) {
    return { ok: false, reason: 'not-found', path: normalizedPath }
  }

  return { ok: true, path: normalizedPath, sheet }
}
