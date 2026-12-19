import './App.css'
import type { ReactNode } from 'react'
import type { CellDataUpdateOptions, LoadStatus } from './adapters/spec-editor-session'
import { SpecEditor } from './components/SpecEditor'
import { stringifyJsonToMarkdownTable, type YellowtailRow } from './core/yellowtail-engine'

type AppProps = {
  webToolbar?: ReactNode
  columnHeaders: string[]
  cellData: Map<string, string>
  displayRowCount: number
  displayColCount: number
  colWidths: Map<number, number>
  rowHeights: Map<number, number>
  rowsForExport: YellowtailRow[]
  loadStatus?: LoadStatus
  loadErrorMessage?: string
  saveMessage: string
  clipboardMessage?: string
  getDocumentId?: () => string | number
  storageEnvironment: string
  getLatestCellData?: () => Map<string, string>
  onCellDataChange: (next: Map<string, string>) => void
  onCellDataUpdate?: (
    updater: (current: Map<string, string>) => Map<string, string>,
    options?: CellDataUpdateOptions,
  ) => string | void
  onClipboardMessage?: (message: string) => void
  onColWidthsChange: (next: Map<number, number>) => void
  onExpandNearBottom: () => void
  onExpandNearRight: () => void
  /** 貼り付けなどで必要な表示行数・列数を確保（はみ出し分は拡張）。 */
  onEnsureDisplaySize: (minRows: number, minCols: number) => string | void
  onRowHeightChange: (rowIndex: number, heightPx: number) => void
  onSave: () => void
  onRetryLoad?: () => void
  undoRedo?: {
    canUndo: boolean
    canRedo: boolean
    undo: () => void
    redo: () => void
  }
}

function App({
  webToolbar,
  columnHeaders,
  cellData,
  displayRowCount,
  displayColCount,
  colWidths,
  rowHeights,
  rowsForExport,
  loadStatus,
  loadErrorMessage,
  saveMessage,
  clipboardMessage,
  getDocumentId,
  storageEnvironment,
  getLatestCellData,
  onCellDataChange,
  onCellDataUpdate,
  onClipboardMessage,
  onColWidthsChange,
  onExpandNearBottom,
  onExpandNearRight,
  onEnsureDisplaySize,
  onRowHeightChange,
  onSave,
  onRetryLoad,
  undoRedo,
}: AppProps) {
  const draftBlocked = loadStatus !== undefined && loadStatus !== 'ready'
  return (
    <main className={webToolbar ? 'app-shell web-editor' : 'app-shell'}>
      {webToolbar || <div className="app-shell__intro">
        <h1>YellowTail Spec Editor</h1>
        <p>
          UIは表示に専念し、保存はアダプタ層を経由します（現在: {storageEnvironment}）。
        </p>
      </div>}

      <div className="spec-grid-fixed-frame" inert={draftBlocked}>
        <SpecEditor
          key={getDocumentId?.()}
          columnHeaders={columnHeaders}
          data={cellData}
          displayRowCount={displayRowCount}
          displayColCount={displayColCount}
          colWidths={colWidths}
          rowHeights={rowHeights}
          getDocumentId={getDocumentId}
          getLatestCellData={getLatestCellData}
          onCellDataChange={onCellDataChange}
          onCellDataUpdate={onCellDataUpdate}
          onClipboardMessage={onClipboardMessage}
          onColWidthsChange={onColWidthsChange}
          onExpandNearBottom={onExpandNearBottom}
          onExpandNearRight={onExpandNearRight}
          onEnsureDisplaySize={onEnsureDisplaySize}
          onRowHeightChange={onRowHeightChange}
          undoRedo={undoRedo}
        />
      </div>

      {!webToolbar && <div className="app-shell__meta">
        <section>
          <button type="button" onClick={onSave} disabled={draftBlocked}>
            保存（StorageAdapter経由）
          </button>
          {loadStatus === 'loading' ? <p aria-live="polite">下書きを読み込み中...</p> : null}
          {loadStatus === 'error' && loadErrorMessage ? (
            <div role="alert">
              <p>{loadErrorMessage}</p>
              {onRetryLoad ? (
                <button type="button" onClick={onRetryLoad}>
                  再試行
                </button>
              ) : null}
            </div>
          ) : null}
          {saveMessage && saveMessage !== loadErrorMessage ? <p>{saveMessage}</p> : null}
          {clipboardMessage ? <p role="alert">{clipboardMessage}</p> : null}
        </section>

        <section>
          <h2>Sparse cell map (preview)</h2>
          <pre>{JSON.stringify(Object.fromEntries(cellData), null, 2)}</pre>
        </section>
        <section>
          <h2>JSON Preview (exported rows)</h2>
          <pre>{JSON.stringify(rowsForExport, null, 2)}</pre>
        </section>
        <section>
          <h2>Markdown Preview</h2>
          <pre>{stringifyJsonToMarkdownTable(rowsForExport, columnHeaders)}</pre>
        </section>
      </div>}
    </main>
  )
}

export default App
