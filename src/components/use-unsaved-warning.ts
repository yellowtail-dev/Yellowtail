import { useEffect } from 'react'

export function useUnsavedWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return

    function warnBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = true
    }

    window.addEventListener('beforeunload', warnBeforeUnload)
    return () => window.removeEventListener('beforeunload', warnBeforeUnload)
  }, [dirty])
}
