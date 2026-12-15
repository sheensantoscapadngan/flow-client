import { defineConfig } from '@playwright/test'

// The app on the real engine with stand-in agents (tests/live): slower, and run on its own with `npm run test:live`.
export default defineConfig({
  testDir: 'tests/live',
  timeout: 240_000,
  workers: 1,
  reporter: [['list']]
})
