import { fileURLToPath } from 'node:url'
import { preview } from 'vite'

// Serve the original gateway UI without transforming its classic scripts or Opus worker.
const gateway = fileURLToPath(new URL('../../apps/gateway/', import.meta.url))
const target = process.env.SK_TEST_GATEWAY_ORIGIN || 'http://127.0.0.1:18081'
const server = await preview({
  configFile: false,
  root: gateway,
  base: '/client/',
  appType: 'mpa',
  build: { outDir: 'client', emptyOutDir: false },
  preview: {
    host: '127.0.0.1',
    port: 18082,
    strictPort: true,
    cors: false,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self'; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    },
    proxy: {
      '^/gateway/v1/(?:capabilities|configurations)$': { target },
      '^/gateway/v1/ws$': { target, ws: true },
    },
  },
})
server.printUrls()
