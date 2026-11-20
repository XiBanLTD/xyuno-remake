import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { dedupe: ['react', 'react-dom', '@radix-ui/react-popover', 'tailwind-merge'], alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { port: 5173, strictPort: true, proxy: {
    "^/api/(?:admin-auth/(?:config|login/(?:password|token|sms)|sms/challenges|me|profile|logout|reauth)|admin-users(?:/[A-Za-z0-9_.-]+(?:/phone/(?:challenges|confirm(?:/[a-fA-F0-9-]{36})?))?)?)(?:\\?.*)?$": {
      target: process.env.BUSINESS_ADMIN_AUTH_TARGET || "http://127.0.0.1:18086", changeOrigin: false,
    },
    "/admin/v1": { target: process.env.BUSINESS_ADMIN_API_TARGET || "http://127.0.0.1:18087", changeOrigin: false } } },
})
