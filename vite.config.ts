/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Derive's API does not send CORS headers for arbitrary origins, so the
// browser talks to /api/derive and Vite forwards it upstream.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api/derive': {
        target: 'https://api.derive.xyz',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/derive/, '/v3/public'),
      },
    },
  },
  test: {
    environment: 'node',
  },
})
