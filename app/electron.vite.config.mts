import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': resolve('src/shared') } },
    // FLOW_APP_UPDATE_TEST_BUILD (a JSON object of environment variables) makes a build for the local update test,
    // which bakes that environment in (src/main/index.ts). Every other build gets '' and has no feed override at all.
    define: { __FLOW_UPDATE_TEST_ENV__: JSON.stringify(process.env.FLOW_APP_UPDATE_TEST_BUILD ?? '') }
  },
  preload: { resolve: { alias: { '@shared': resolve('src/shared') } } },
  renderer: {
    root: 'src/renderer',
    resolve: { alias: { '@shared': resolve('src/shared') } },
    plugins: [react(), tailwindcss()]
  }
})
