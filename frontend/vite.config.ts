import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// Only for `npm run dev`. The built page is served by FastAPI itself, so it needs no proxy.
// Not "localhost": uvicorn listens on 127.0.0.1 only, and on Windows localhost can mean ::1.
const API = 'http://127.0.0.1:8000'

export default defineConfig({
  plugins: [react()],
  // The page contains the chart library. Whoever gets the page gets its licence too.
  build: { license: { fileName: 'licenses.md' } },
  // Otherwise a test that reads a CSS file gets an empty text.
  test: { css: true },
  server: {
    proxy: {
      '/alerts': API,
      '/market': API,
      '/replay': API,
      '/ws': { target: API, ws: true },
    },
  },
})
