import {
  createProject,
  normalizeSheetPath,
  resolveSheet,
  type CreateProjectResult,
  type Project,
  type ProjectSheet,
} from '../models/project'
import type { ProjectStorage } from '../storage/project-storage'
import type { SpecCodec } from './spec-codec'

/** storage は呼び出し元が対象の Project root に合わせて用意する。 */
export interface ProjectIO {
  readonly storage: ProjectStorage
  readonly codec: SpecCodec
}

type PathError = { ok: false; reason: 'invalid-path' | 'not-found'; path: string }
type FileError<Operation extends 'read' | 'write'> = {
  ok: false
  reason: `${Operation}-failed` | 'codec-failed'
  path: string
  cause: unknown
}

export type LoadProjectResult =
  | CreateProjectResult
  | PathError
  | FileError<'read'>
  | { ok: false; reason: 'list-failed'; cause: unknown }

export type SaveSheetResult = { ok: true } | PathError | FileError<'write'>

/** 一覧から .spec だけを読み、全件の変換に成功してから Project を構築する。 */
export async function loadProject(root: string, { storage, codec }: ProjectIO): Promise<LoadProjectResult> {
  let paths: readonly string[]
  try {
    paths = await storage.listFiles()
  } catch (cause) {
    return { ok: false, reason: 'list-failed', cause }
  }

  const sheetPaths = new Set<string>()
  for (const path of paths) {
    if (!path.endsWith('.spec')) continue
    const normalized = normalizeSheetPath(path)
    if (normalized === undefined) return { ok: false, reason: 'invalid-path', path }
    if (sheetPaths.has(normalized)) return { ok: false, reason: 'duplicate-path', path: normalized }
    sheetPaths.add(normalized)
  }

  const sheets: ProjectSheet[] = []
  for (const path of sheetPaths) {
    let text: string | undefined
    try {
      text = await storage.readText(path)
    } catch (cause) {
      return { ok: false, reason: 'read-failed', path, cause }
    }
    if (text === undefined) return { ok: false, reason: 'not-found', path }

    try {
      sheets.push({ path, sheet: codec.parse(text) })
    } catch (cause) {
      return { ok: false, reason: 'codec-failed', path, cause }
    }
  }
  return createProject({ root, sheets })
}

// ストレージごとに、正規化済みパスへの最後の書き込みだけを保持する。
const pendingWrites = new WeakMap<ProjectStorage, Map<string, Promise<void>>>()

async function writeInOrder(storage: ProjectStorage, path: string, text: string): Promise<void> {
  let writes = pendingWrites.get(storage)
  if (!writes) {
    writes = new Map()
    pendingWrites.set(storage, writes)
  }

  const previous = writes.get(path)
  const write = () => storage.writeText(path, text)
  // 先行する保存が失敗しても次の保存は試み、各呼び出しに自身の結果を返す。
  const current = previous ? previous.then(write, write) : write()
  writes.set(path, current)
  try {
    await current
  } finally {
    if (writes.get(path) === current) writes.delete(path)
  }
}

export async function saveSheet(
  project: Project,
  path: string,
  { storage, codec }: ProjectIO,
): Promise<SaveSheetResult> {
  if (!path.endsWith('.spec')) return { ok: false, reason: 'invalid-path', path }
  const resolved = resolveSheet(project, path)
  if (!resolved.ok) return resolved

  let text: string
  try {
    text = codec.serialize(resolved.sheet)
  } catch (cause) {
    return { ok: false, reason: 'codec-failed', path: resolved.path, cause }
  }
  try {
    await writeInOrder(storage, resolved.path, text)
  } catch (cause) {
    return { ok: false, reason: 'write-failed', path: resolved.path, cause }
  }
  return { ok: true }
}
