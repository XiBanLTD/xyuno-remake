import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readReleaseTarget } from './src/live/release-target'
import { isLegacyAllowedRequest } from './src/live/v0/legacy-routes'
import { defineConfig, loadEnv, type Connect } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'

function localOrigin(value: string | undefined) {
  if (!value) return undefined;
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw new Error('旧管理目标必须是已确认的本地 HTTP origin。');
  return url.origin;
}
export default defineConfig(({ mode, command }) => {
  readReleaseTarget({ ...loadEnv(mode, fileURLToPath(new URL('.', import.meta.url)), 'VITE_'), ...process.env });
  const local = loadEnv(mode, fileURLToPath(new URL('.', import.meta.url)), 'BUSINESS_ADMIN_');
const legacyApi = localOrigin(process.env.BUSINESS_ADMIN_V0_API_TARGET || local.BUSINESS_ADMIN_V0_API_TARGET);
const legacyAuth = localOrigin(process.env.BUSINESS_ADMIN_V0_AUTH_TARGET || local.BUSINESS_ADMIN_V0_AUTH_TARGET);
const legacyWorkflow = localOrigin(process.env.BUSINESS_ADMIN_V0_WORKFLOW_TARGET || local.BUSINESS_ADMIN_V0_WORKFLOW_TARGET || 'http://127.0.0.1:18188');
const legacyConfigured = !!legacyApi && !!legacyAuth;
const legacyId = legacyConfigured ? 'local-xyuno-v0-' + createHash('sha256').update(legacyApi + '|' + legacyAuth).digest('hex').slice(0, 12) : 'local-xyuno-v0-unconfigured';

const legacyBoundary: Connect.NextHandleFunction = (req, res, next) => {
        const path = (req.url || '').split('?')[0];
        if (!path.startsWith('/business-targets/v0/')) return next();
        const productPrefix = '/business-targets/v0/product/';
        const allowed = (req.method === 'GET' && path === '/business-targets/v0/auth/bootstrap' && !/[#\\\x00-\x20\x7f]/.test(req.url || ''))
          || (path.startsWith(productPrefix) && isLegacyAllowedRequest(req.method || '', 'product/' + (req.url || '').slice(productPrefix.length)));
        if (!legacyConfigured || !allowed) {
          res.statusCode = legacyConfigured ? 403 : 503;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: { code: legacyConfigured ? 'legacy_route_forbidden' : 'target_unconfigured', message: legacyConfigured ? '旧管理目标仅开放已接入的接口和操作。' : '尚未配置旧管理目标。' } }));
          return;
        }
        delete req.headers.cookie;
        next();
};
return {
  define: {
    'import.meta.env.VITE_LOCAL_ANALYTICS_PREVIEW': JSON.stringify(command === 'serve'
      && existsSync(fileURLToPath(new URL('../.runtime/business-admin-local/history-preview.enabled', import.meta.url)))
      && process.env.BUSINESS_ADMIN_API_TARGET === 'http://127.0.0.1:18187'
      && (!process.env.BUSINESS_ADMIN_AUTH_TARGET || process.env.BUSINESS_ADMIN_AUTH_TARGET === 'http://127.0.0.1:18086') ? '1' : '0'),
    'import.meta.env.VITE_BUSINESS_V0_CONFIGURED': JSON.stringify(legacyConfigured ? '1' : '0'),
    'import.meta.env.VITE_BUSINESS_V0_TARGET_ID': JSON.stringify(legacyId),
    'import.meta.env.VITE_BUSINESS_V1_TARGET_ID': JSON.stringify('local-remake-v1-' + createHash('sha256').update((process.env.BUSINESS_ADMIN_AUTH_TARGET || 'http://127.0.0.1:18086') + '|' + (process.env.BUSINESS_ADMIN_API_TARGET || 'http://127.0.0.1:18087')).digest('hex').slice(0, 12)),
  },
  plugins: [react(), tailwindcss(), {
    name: 'legacy-business-boundary',
    configureServer(server) { server.middlewares.use(legacyBoundary); },
    configurePreviewServer(server) { server.middlewares.use(legacyBoundary); },
  }],
  resolve: { dedupe: ['@radix-ui/react-select', '@radix-ui/react-checkbox', 'lucide-react', 'react', 'react-dom', 'sonner', '@tanstack/react-router', '@radix-ui/react-popover', 'tailwind-merge', 'react-day-picker'], alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { port: 5173, strictPort: true, proxy: {
    ...(legacyConfigured ? {
      '^/business-targets/v0/product/tickets/events/ws$': { target: legacyApi!, changeOrigin: false, ws: true, rewrite: (path: string) => path.replace('/business-targets/v0/product/', '/admin/v1/product/'), configure: proxy => { proxy.on('proxyReqWs', request => request.removeHeader('cookie')); } },
      '^/business-targets/v0/product/(?:work-orders|workflows|reviewers|creators/sync|reports/sync)(?:/|\\?|$)': { target: legacyWorkflow!, changeOrigin: false,
        rewrite: (path: string) => path.replace('/business-targets/v0/product/', '/admin/v1/product/'),
        configure: (proxy) => {
          proxy.on('proxyReq', proxyReq => { proxyReq.setHeader('X-Business-Target-Id', legacyId); });
          proxy.on('proxyRes', response => { delete response.headers['set-cookie']; });
        } },
      '/business-targets/v0/product/': { target: legacyApi!, changeOrigin: false, rewrite: (path: string) => path.replace('/business-targets/v0/product/', '/admin/v1/product/'), configure: (proxy: { on: (event: 'proxyRes', listener: (response: { headers: Record<string, unknown> }) => void) => void }) => { proxy.on('proxyRes', response => { delete response.headers['set-cookie']; }); } },
      '/business-targets/v0/auth/': { target: legacyAuth!, changeOrigin: false, rewrite: (path: string) => path.replace('/business-targets/v0/auth/', '/api/'), configure: (proxy: { on: (event: 'proxyRes', listener: (response: { headers: Record<string, unknown> }) => void) => void }) => { proxy.on('proxyRes', response => { delete response.headers['set-cookie']; }); } },
    } : {}),
    "^/api/(?:service-connections(?:/capabilities|/diagnostics|/certificates(?:/[A-Za-z0-9_-]+/download)?|/clients(?:/requests/lookup|/[A-Za-z0-9_-]+(?:/diagnostics|/certificates(?:/generate)?|/tests|/activations|/reconcile|/resume|/restorations|/download)?)?|/authorization(?:/(?:business-to-client|client-to-business))?|/catalog|/requests/lookup|/[0-9a-f-]+(?:/audit|/revisions(?:/[1-9][0-9]*/discard)?|/tests(?:/[0-9a-f-]+)?|/activations|/restorations|/operations/[0-9a-f-]+(?:/reconcile|/resume)?)?)?|admin-auth/(?:config|login/(?:password|token|sms)|sms/challenges|me|profile|logout|reauth)|admin-users(?:/[A-Za-z0-9_.-]+(?:/phone/(?:challenges|confirm(?:/[a-fA-F0-9-]{36})?))?)?)(?:\\?.*)?$": {
      target: process.env.BUSINESS_ADMIN_AUTH_TARGET || "http://127.0.0.1:18086", changeOrigin: false,
    },
    "/integrations/v1": { target: process.env.BUSINESS_ADMIN_API_TARGET || "http://127.0.0.1:18087", changeOrigin: false },
    "/admin/v1": { target: process.env.BUSINESS_ADMIN_API_TARGET || "http://127.0.0.1:18087", changeOrigin: false, ws: true } } },
};
})
