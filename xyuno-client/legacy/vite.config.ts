import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'CLIENT_');
  const clientApi = {
    target: process.env.CLIENT_API_ORIGIN || env.CLIENT_API_ORIGIN || 'http://127.0.0.1:18085',
    rewrite: (path: string) => path.replace(/^\/webapp2/, ''),
  };
  return {
    base: '/webapp2/',
    plugins: [vue()],
    server: {
      host: '127.0.0.1',
      port: 5188,
      strictPort: true,
      proxy: {
        '/webapp2/api/': { ...clientApi, ws: true },
        '/webapp2/v1/': clientApi,
        '/webapp2/app2-api/': clientApi,
        '/gateway/': { target: env.CLIENT_GATEWAY_ORIGIN || 'http://127.0.0.1:18081', changeOrigin: true, ws: true },
      },
    },
    build: { chunkSizeWarningLimit: 600 },
  };
});
