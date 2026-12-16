import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@shared': resolve(import.meta.dirname, 'src/shared') } },
  // The app's words as on a Mac wherever the tests run (shared/platform.ts); Linux's are tested by name.
  test: { include: ['tests/unit/**/*.test.ts'], env: { FLOW_APP_PLATFORM: 'darwin' } }
})
