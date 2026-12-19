import { readFileSync } from 'node:fs'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

const emitRootLicensePlugin: Plugin = {
  name: 'emit-root-license',
  apply: 'build',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'LICENSE',
      source: readFileSync(new URL('./LICENSE', import.meta.url), 'utf8'),
    })
  },
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), emitRootLicensePlugin],
  build: {
    license: {
      fileName: 'THIRD_PARTY_NOTICES.md',
    },
  },
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['**/*.{test,spec}.{ts,tsx}', '**/*.d.ts'],
      reportsDirectory: 'reports/coverage',
      reporter: ['text', 'html', 'json-summary', 'json'],
    },
  },
})
