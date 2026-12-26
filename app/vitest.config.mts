import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@shared': resolve(import.meta.dirname, 'src/shared') } },
  // The app's words as on a Mac wherever the tests run (shared/platform.ts); Linux's are tested by name.
  // Remote access's folder (main/link.ts) is one that does not exist, so no test reads the one in the home folder of
  // whoever runs them; the tests of remote access name their own.
  test: { include: ['tests/unit/**/*.test.ts'], env: { FLOW_APP_PLATFORM: 'darwin', FLOW_APP_LINK_DIR: resolve(import.meta.dirname, 'tests/unit/.no-link') } }
})
