import vue from '@vitejs/plugin-vue';
import { defineConfig, type ProxyOptions } from 'vite';
import { vendorAssets } from './vendor-plugin';

// The player is mounted at /webapp2/ so it shares the v1 session cookie path.
const base = '/webapp2/';

// The development server stands in for the gateway: it strips the /webapp2
// prefix and forwards to a local v1 Client. Origin and Host stay untouched so
// the Client's same-origin check sees the page origin (WEBAPP2_PUBLIC_ORIGIN).
function clientProxy(): Record<string, ProxyOptions> {
  const target = process.env.PLAYER_WEB_CLIENT_ORIGIN;
  if (!target) throw new Error('开发服务器需要 PLAYER_WEB_CLIENT_ORIGIN（本地 v1 Client 的地址，例如 http://127.0.0.1:18185）。');
  const strip = (path: string) => path.replace(/^\/webapp2/, '');
  return {
    // WebSocket upgrades (/api/v1/ws, /api/v1/social/ws) share this rule.
    '/webapp2/api/v1': { target, ws: true, rewrite: strip },
    '/webapp2/app2-api/health': { target, rewrite: strip },
    '/local-private-assets': { target },
  };
}

export default defineConfig(({ command }) => ({
  base: command === 'build' ? './' : base,
  plugins: [vue(), vendorAssets()],
  server: {
    fs: { allow: [new URL('../../', import.meta.url).pathname] },
    port: 18083,
    strictPort: true,
    proxy: command === 'serve' ? clientProxy() : undefined,
  },
  build: { chunkSizeWarningLimit: 600 },
}));
