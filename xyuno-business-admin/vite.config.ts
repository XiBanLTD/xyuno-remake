import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { dedupe: ['@radix-ui/react-select', '@radix-ui/react-checkbox', 'lucide-react', 'react', 'react-dom', 'sonner', '@tanstack/react-router', '@radix-ui/react-popover', 'tailwind-merge', 'react-day-picker'], alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { port: 5173, strictPort: true, proxy: {
    "^/api/(?:service-connections(?:/capabilities|/diagnostics|/certificates(?:/[A-Za-z0-9_-]+/download)?|/clients(?:/requests/lookup|/[A-Za-z0-9_-]+(?:/diagnostics|/certificates(?:/generate)?|/tests|/activations|/reconcile|/resume|/restorations|/download)?)?|/authorization(?:/(?:business-to-client|client-to-business))?|/catalog|/requests/lookup|/[0-9a-f-]+(?:/audit|/revisions(?:/[1-9][0-9]*/discard)?|/tests(?:/[0-9a-f-]+)?|/activations|/restorations|/operations/[0-9a-f-]+(?:/reconcile|/resume)?)?)?|admin-auth/(?:config|login/(?:password|token|sms)|sms/challenges|me|profile|logout|reauth)|admin-users(?:/[A-Za-z0-9_.-]+(?:/phone/(?:challenges|confirm(?:/[a-fA-F0-9-]{36})?))?)?)(?:\\?.*)?$": {
      target: process.env.BUSINESS_ADMIN_AUTH_TARGET || "http://127.0.0.1:18086", changeOrigin: false,
    },
    "/integrations/v1": { target: process.env.BUSINESS_ADMIN_API_TARGET || "http://127.0.0.1:18087", changeOrigin: false },
    "/admin/v1": { target: process.env.BUSINESS_ADMIN_API_TARGET || "http://127.0.0.1:18087", changeOrigin: false } } },
})
