/// <reference types="vitest/config" />
import { defineConfig, type ProxyOptions } from 'vite'
import react from '@vitejs/plugin-react'

// Derive's API does not send CORS headers for arbitrary origins, so the
// browser talks to /api/derive and the server forwards it upstream.
// Production (Vercel) does the same via the rewrite in vercel.json.
const deriveProxy: Record<string, ProxyOptions> = {
  '/api/derive': {
    target: 'https://api.derive.xyz',
    changeOrigin: true,
    rewrite: (path) => path.replace(/^\/api\/derive/, '/v3/public'),
  },
}

export default defineConfig({
  plugins: [react()],
  server: { proxy: deriveProxy },
  preview: { proxy: deriveProxy },
  test: {
    environment: 'node',
  },
})
