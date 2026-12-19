import type { BrowserStoragePort, StorageAdapter } from '../core/storage/storage-adapter'

export class BrowserStorageAdapter implements StorageAdapter {
  readonly environment = 'browser' as const
  private readonly getStorage: () => BrowserStoragePort

  constructor(storage: BrowserStoragePort | (() => BrowserStoragePort)) {
    this.getStorage = typeof storage === 'function' ? storage : () => storage
  }

  async readText(path: string): Promise<string> {
    return this.getStorage().getItem(path) ?? ''
  }

  async readDraft(path: string): Promise<string | null> {
    return this.getStorage().getItem(path)
  }

  async writeText(path: string, content: string): Promise<void> {
    this.getStorage().setItem(path, content)
  }
}
