import { defineConfig } from '@playwright/test'

// `npm run test:e2e` (scripts/e2e.mjs) gives each run its own build and its own output folder, so runs in the same
// folder never share either; Playwright empties its output folder when a run starts.
export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: process.env.FLOW_APP_E2E_RESULTS || 'test-results',
  timeout: 60_000,
  workers: 1,
  reporter: [['list']]
})
