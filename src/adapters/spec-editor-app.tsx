import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import App from '../App'
import type { StorageAdapter } from '../core/storage/storage-adapter'
import { DEFAULT_SPEC_STORAGE_KEY, SpecEditorSession } from './spec-editor-session'
import { WebFileToolbar } from '../components/WebFileToolbar'

type SpecEditorAppProps = {
  storageAdapter: StorageAdapter
  storageKey?: string
}

export function SpecEditorApp({
  storageAdapter,
  storageKey = DEFAULT_SPEC_STORAGE_KEY,
}: SpecEditorAppProps) {
  const [session] = useState(() => new SpecEditorSession(storageAdapter, storageKey))
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot)
  const initializedTargetRef = useRef<{
    storageAdapter: StorageAdapter
    storageKey: string
  } | null>(null)

  useLayoutEffect(() => {
    const prev = initializedTargetRef.current
    if (prev === null) {
      initializedTargetRef.current = { storageAdapter, storageKey }
      void session.load()
      return
    }
    if (prev.storageAdapter === storageAdapter && prev.storageKey === storageKey) {
      // React StrictMode の再実行では同一ターゲットへの重複読み込みを行わない。
      return
    }
    initializedTargetRef.current = { storageAdapter, storageKey }
    void session.switchTarget(storageAdapter, storageKey)
  }, [session, storageAdapter, storageKey])

  const handleSave = useCallback(() => {
    void session.save()
  }, [session])

  const handleRetryLoad = useCallback(() => {
    void session.retryLoad()
  }, [session])

  const undoRedo = useMemo(
    () => ({
      canUndo: snapshot.canUndo,
      canRedo: snapshot.canRedo,
      undo: session.undo,
      redo: session.redo,
    }),
    [snapshot.canUndo, snapshot.canRedo, session],
  )

  return (
    <App
      webToolbar={storageAdapter.environment === 'browser' && (
        <WebFileToolbar key={storageKey} session={session} snapshot={snapshot} />
      )}
      columnHeaders={snapshot.columnHeaders}
      cellData={snapshot.cellData}
      displayRowCount={snapshot.gridRowCount}
      displayColCount={snapshot.gridColCount}
      colWidths={snapshot.colWidths}
      rowHeights={snapshot.rowHeights}
      rowsForExport={snapshot.rowsForExport}
      loadStatus={snapshot.loadStatus}
      loadErrorMessage={snapshot.loadErrorMessage}
      saveMessage={snapshot.saveMessage}
      clipboardMessage={snapshot.clipboardMessage}
      getDocumentId={session.getDocumentId}
      storageEnvironment={snapshot.storageEnvironment}
      getLatestCellData={session.getLatestCellData}
      onCellDataChange={session.setCellData}
      onCellDataUpdate={session.updateCellData}
      onClipboardMessage={session.setClipboardMessage}
      onColWidthsChange={session.setColWidths}
      onExpandNearBottom={session.expandNearBottom}
      onExpandNearRight={session.expandNearRight}
      onEnsureDisplaySize={session.ensureDisplaySize}
      onRowHeightChange={session.setRowHeight}
      onSave={handleSave}
      onRetryLoad={handleRetryLoad}
      undoRedo={undoRedo}
    />
  )
}
