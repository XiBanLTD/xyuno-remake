import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  base: '/webapp2/',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('../xyuno-business-admin/src', import.meta.url)) },
    dedupe: ['@radix-ui/react-select', '@radix-ui/react-checkbox', 'lucide-react', 'react', 'react-dom', 'sonner', '@tanstack/react-router', '@radix-ui/react-dialog', '@radix-ui/react-alert-dialog','@radix-ui/react-popover','tailwind-merge'],
  },
  server: { host: '127.0.0.1', port: 18083, strictPort: true },
})
