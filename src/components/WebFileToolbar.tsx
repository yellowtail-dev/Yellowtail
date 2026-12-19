import { useUnsavedWarning } from './use-unsaved-warning'
import { useRef, useState } from 'react'
import { Download, FilePlus2, FolderOpen, LifeBuoy, Redo2, Save, Table2, Undo2 } from 'lucide-react'
import { decodeRecovery, encodeRecovery, type RecoveryFailure } from '../adapters/recovery-json'
import {
  newTestSpecTemplateDocument,
  newYtlDocument,
  openYtlFile,
  prepareYtlDownload,
  type YtlDocument,
} from '../adapters/ytl-file'
import type { SpecEditorSession, SpecEditorSessionSnapshot } from '../adapters/spec-editor-session'
import { YtlByteError, type YtlEncoding, type YtlEol } from '../core/io/ytl-bytes'
import './WebFileToolbar.css'

type Choice = { file: File; encoding?: YtlEncoding; kind: 'encoding' | 'eol' }

function errorText(error: unknown): string {
  if (error instanceof YtlByteError && error.placement) {
    const { row, column } = error.placement
    return `${row + 1}行 ${column + 1}列：${error.message}`
  }
  return error instanceof Error ? error.message : 'ファイルを処理できませんでした。'
}

function downloadFile({ name, bytes }: { name: string; bytes: Uint8Array }, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type }))
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = name
    link.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}

type Props = { session: SpecEditorSession; snapshot: SpecEditorSessionSnapshot }

export function WebFileToolbar({ session, snapshot }: Props) {
  const picker = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  const [name, setName] = useState('untitled.ytl')
  const [settings, setSettings] = useState(() => newYtlDocument().settings)
  const [choice, setChoice] = useState<Choice | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ cells: YtlDocument['cellData']; message: string } | null>(null)
  const [showRecovery, setShowRecovery] = useState(false)
  const [failure, setFailure] = useState<RecoveryFailure | null>(null)
  const ready = snapshot.loadStatus === 'ready'
  const targetLabel = snapshot.editingYtl ? (name.trim() || 'ファイル名未設定') : 'ブラウザーの下書き'
  const statusMessage = busy || snapshot.loadStatus === 'loading'
    ? '読み込み中…'
    : notice?.cells === snapshot.cellData ? notice.message : ''

  useUnsavedWarning(snapshot.hasUnsavedChanges)

  function replace(doc: YtlDocument, recovered?: RecoveryFailure | null) {
    const current = session.getSnapshot()
    if (current.hasUnsavedChanges &&
        !window.confirm('現在の編集内容を破棄して切り替えますか？')) return
    session.replaceWithYtl(doc.cellData)
    setName(doc.name)
    setSettings(doc.settings)
    setError('')
    setChoice(null)
    setFailure(recovered ?? null)
    setShowRecovery(false)
    setNotice(recovered === undefined ? null : { cells: doc.cellData, message: '復旧JSONから復元しました' })
  }

  async function open(file: File, encoding?: YtlEncoding, eol?: YtlEol) {
    const id = ++request.current
    const previous = session.getLatestCellData()
    const documentId = session.getDocumentId()
    setChoice(null)
    setError('')
    setNotice(null)
    setBusy(true)
    try {
      const recovery = /\.json$/i.test(file.name)
        ? decodeRecovery(new Uint8Array(await file.arrayBuffer()))
        : null
      const doc = recovery?.doc ?? await openYtlFile(file, encoding, eol)
      if (!doc || id !== request.current || documentId !== session.getDocumentId()) return
      // Enter やフォーカス移動の前は、入力中の値がまだセッションに反映されない。
      const activeEditor = picker.current?.closest('main')?.querySelector('.spec-cell-editor')
      if (activeEditor || session.getLatestCellData() !== previous) {
        setError('読み込み中に表が変更されました。編集内容を確認してからもう一度開いてください。')
        return
      }
      replace(doc, recovery?.failure)
    } catch (cause) {
      if (id !== request.current || documentId !== session.getDocumentId()) return
      if (cause instanceof YtlByteError && cause.code === 'ambiguous-encoding') {
        setChoice({ file, kind: 'encoding' })
      } else if (cause instanceof YtlByteError && cause.code === 'mixed-eol') {
        setChoice({ file, encoding, kind: 'eol' })
      } else {
        setError(errorText(cause))
      }
    } finally {
      if (id === request.current) setBusy(false)
    }
  }

  function download() {
    setError('')
    setNotice(null)
    try {
      const cellData = session.getLatestCellData()
      const output = prepareYtlDownload({ name, settings, cellData })
      downloadFile(output)
      setName(output.name)
      setNotice({ cells: cellData, message: 'ダウンロードを開始しました' })
      setFailure(null)
      setShowRecovery(false)
    } catch (cause) {
      setFailure(cause instanceof YtlByteError
        ? { code: cause.code, placement: cause.placement }
        : { code: 'download-failed' })
      setError(errorText(cause))
    }
  }

  async function saveDraft() {
    setNotice(null)
    setError('')
    const id = session.getDocumentId()
    const result = await session.save()
    if (session.getDocumentId() !== id) return
    setFailure(result.ok ? null : result.failure ?? { code: 'draft-save-failed' })
  }

  function downloadRecovery() {
    setNotice(null)
    try {
      const cellData = session.getLatestCellData()
      const bytes = encodeRecovery({ name, settings, cellData }, failure)
      const base = name.trim().replace(/\.ytl$/i, '').replace(/[\\/:*?"<>|]/g, '_') || 'untitled'
      downloadFile({ name: base + '.recovery.json', bytes }, 'application/json')
      setNotice({ cells: cellData, message: '復旧JSONのダウンロードを開始しました' })
      setError('')
    } catch {
      setError('復旧JSONを出力できませんでした。編集内容はそのままです。もう一度お試しください。')
    }
  }

  return (
    <header className="file-tools">
      <div className="file-tools__row file-tools__primary">
        <h1><Table2 aria-hidden size={22} />YellowTail</h1>
        <button type="button" onClick={() => {
          request.current++
          setBusy(false)
          replace(newTestSpecTemplateDocument())
        }}><FilePlus2 aria-hidden />新規作成</button>
        <button type="button" onClick={() => picker.current?.click()} disabled={snapshot.loadStatus === 'loading'}>
          <FolderOpen aria-hidden />開く
        </button>
        <input ref={picker} type="file" accept=".ytl,.json" hidden onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void open(file)
        }} />
        <div className="file-tools__group" role="group" aria-label="編集履歴">
          <button type="button" onClick={session.undo} disabled={!ready || busy || !snapshot.canUndo}
            title="元に戻す (Ctrl+Z)"><Undo2 aria-hidden />元に戻す</button>
          <button type="button" onClick={session.redo} disabled={!ready || busy || !snapshot.canRedo}
            title="やり直す (Ctrl+Y)"><Redo2 aria-hidden />やり直す</button>
        </div>
        <div className="file-tools__save-group">
          <input className="file-tools__name" aria-label="ファイル名" value={name} disabled={busy}
            onChange={event => { setName(event.target.value); setNotice(null) }} />
          <button className="file-tools__download" type="button" disabled={!ready || busy}
            onClick={download}><Download aria-hidden />ダウンロード</button>
        </div>
      </div>

      <div className="file-tools__row file-tools__info">
        <span className="file-tools__target" data-spec-target-file={targetLabel}>{targetLabel}</span>
        {ready && <span
          className={snapshot.hasUnsavedChanges
            ? 'file-tools__state file-tools__state--unsaved'
            : 'file-tools__state'}
          data-spec-unsaved={snapshot.hasUnsavedChanges ? 'true' : 'false'}
        >{snapshot.hasUnsavedChanges ? '未保存の変更あり' : '変更なし'}</span>}
        <span>{settings.encoding === 'cp932' ? 'CP932' : settings.bom ? 'UTF-8 (BOM)' : 'UTF-8'}</span>
        <span>{settings.eol.toUpperCase()}</span>
        <span>末尾改行{settings.finalNewline ? 'あり' : 'なし'}</span>
        <span role="status">{statusMessage}</span>
        <div className="file-tools__secondary">
          {!snapshot.editingYtl && <button type="button" disabled={!ready || snapshot.saveStatus === 'saving'}
            onClick={() => void saveDraft()}><Save aria-hidden />ブラウザーに下書き保存</button>}
          <button type="button" aria-expanded={showRecovery} onClick={() => setShowRecovery(!showRecovery)}>
            <LifeBuoy aria-hidden />復旧JSON
          </button>
        </div>
      </div>

      {showRecovery && <section className="file-tools__row file-tools__recovery" aria-label="復旧JSON">
        <div>
          <strong>現在の表と保存設定を退避します</strong>
          <p>機密情報を含む場合があります。保管先と共有先にご注意ください。</p>
          <p>復元するには「開く」でダウンロードしたJSONを選択してください。</p>
          {failure && <p>直近の保存エラー {failure.code}
            {failure.placement && '（' + (failure.placement.row + 1) + '行 ' + (failure.placement.column + 1) + '列）'}
          </p>}
        </div>
        <button type="button" onClick={downloadRecovery} disabled={!ready || busy}>
          <Download aria-hidden />復旧JSONをダウンロード
        </button>
      </section>}
      {choice && <div className="file-tools__row file-tools__choice" role="group" aria-label="読み込み設定">
        {choice.kind === 'encoding' ? <>
          <span>「{choice.file.name}」の文字コードを選択してください。</span>
          <button type="button" onClick={() => void open(choice.file, 'utf-8')}>UTF-8</button>
          <button type="button" onClick={() => void open(choice.file, 'cp932')}>CP932</button>
        </> : <>
          <span>改行が混在しています。保存時の行末を選択してください。</span>
          <button type="button" onClick={() => void open(choice.file, choice.encoding, 'lf')}>LF</button>
          <button type="button" onClick={() => void open(choice.file, choice.encoding, 'crlf')}>CRLF</button>
        </>}
        <button type="button" onClick={() => setChoice(null)}>キャンセル</button>
      </div>}
      {error && <p role="alert">{error}</p>}
      {snapshot.clipboardMessage && <p role="alert">{snapshot.clipboardMessage}</p>}
      {snapshot.loadStatus === 'error' ? <div className="file-tools__row" role="alert">
        {snapshot.loadErrorMessage}
        <button type="button" onClick={() => void session.retryLoad()}>再試行</button>
      </div> : snapshot.saveMessage && (
        <p role={snapshot.saveStatus === 'error' ? 'alert' : 'status'}>{snapshot.saveMessage}</p>
      )}
    </header>
  )
}
