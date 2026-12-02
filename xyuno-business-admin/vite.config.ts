import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readReleaseTarget } from './src/live/infra/release-target'
import { isLegacyAllowedRequest } from './src/live/compat/v0/legacy-routes'
import { defineConfig, loadEnv, createLogger, type Connect, type ProxyOptions } from 'vite'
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
// Authentication recovery requests go straight to management and never reach
// the business API access logger. Record transport/status only, never credentials.
function managementDiagnostics(service: 'auth' | 'business' | 'v0-auth' | 'v0-business'): NonNullable<ProxyOptions['configure']> {
  return proxy => {
    const requests = new WeakMap<object, { started: number; id: string }>();
    function apiId(method: string | undefined, rawUrl: string | undefined) {
      const path = (rawUrl || '').split('?')[0];
      const auth = /^\/api\/admin-auth\/(config|me|profile|logout|reauth|login\/(?:token|password|sms)|sms\/challenges)$/.exec(path);
      const admission = /^(?:\/admin\/v1|\/business-targets\/v0)\/product\/(session|overview)$/.exec(path);
      return `${method || 'UNKNOWN'} ${auth ? '/api/admin-auth/' + auth[1] : admission ? path : '/[management-route]'}`;
    }
    proxy.on('proxyReq', (_outgoing, req) => {
      const id = randomUUID();
      requests.set(req, { started: performance.now(), id });
      console.log(JSON.stringify({ timestamp: new Date().toISOString(), level: 'INFO', event: 'admin_proxy_start', service, request_id: id, api_id: apiId(req.method, req.url) }));
    });
    proxy.on('proxyRes', (res, req) => {
      const request = requests.get(req);
      const upstreamId = res.headers['x-request-id'];
      const level = (res.statusCode || 0) >= 500 ? 'ERROR' : (res.statusCode || 0) >= 400 ? 'WARN' : 'INFO';
      const write = level === 'ERROR' ? console.error : level === 'WARN' ? console.warn : console.log;
      write(JSON.stringify({ timestamp: new Date().toISOString(), level, event: 'admin_proxy', service, api_id: apiId(req.method, req.url),
        status: res.statusCode, ...(request ? { request_id: request.id, duration_ms: Math.round(performance.now() - request.started) } : {}),
        ...(typeof upstreamId === 'string' && /^[a-f0-9-]{36}$/i.test(upstreamId) ? { upstream_request_id: upstreamId } : {}) }));
    });
    proxy.on('error', (error, req) => {
      const code = 'code' in error && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'PROXY_ERROR';
      console.error(JSON.stringify({ timestamp: new Date().toISOString(), level: 'ERROR', event: 'admin_proxy_error', service, request_id: requests.get(req)?.id, api_id: apiId(req.method, req.url), code }));
    });
  };
}
export default defineConfig(({ mode, command, isPreview }) => {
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
const logger = createLogger();
const viteError = logger.error.bind(logger);
logger.error = (message, options) => {
  // Vite's default proxy error includes the raw URL and Error.stack. Our proxy
  // events above retain the safe route, code and request ID instead.
  if (message.includes('http proxy error:') || message.includes('ws proxy error:')) return;
  if (message.includes('ws proxy socket error:')) return viteError('[ERROR] WebSocket proxy socket failed', { timestamp: true });
  viteError(message, options);
};
return {
  customLogger: logger,
  define: {
    'import.meta.env.VITE_LOCAL_AUDIT_FIXTURES': JSON.stringify(command === 'serve' && !isPreview && mode === 'development'
      && existsSync(fileURLToPath(new URL('../.runtime/business-admin-local/audit-fixtures.enabled', import.meta.url)))
      && process.env.BUSINESS_ADMIN_API_TARGET === 'http://127.0.0.1:18187'
      && (!process.env.BUSINESS_ADMIN_AUTH_TARGET || process.env.BUSINESS_ADMIN_AUTH_TARGET === 'http://127.0.0.1:18086') ? '1' : '0'),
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
      '^/business-targets/v0/product/tickets/events/ws$': { target: legacyApi!, changeOrigin: false, ws: true, rewrite: (path: string) => path.replace('/business-targets/v0/product/', '/admin/v1/product/'), configure: (proxy, options) => { managementDiagnostics('v0-business')(proxy, options); proxy.on('proxyReqWs', request => request.removeHeader('cookie')); } },
      '^/business-targets/v0/product/(?:taxonomy|work-orders|workflows|reviewers|creators/sync|reports/sync)(?:/|\\?|$)': { target: legacyWorkflow!, changeOrigin: false,
        rewrite: (path: string) => path.replace('/business-targets/v0/product/', '/admin/v1/product/'),
        configure: (proxy, options) => {
          managementDiagnostics('v0-business')(proxy, options);
          proxy.on('proxyReq', proxyReq => { proxyReq.setHeader('X-Business-Target-Id', legacyId); });
          proxy.on('proxyRes', response => { delete response.headers['set-cookie']; });
        } },
      '/business-targets/v0/product/': { target: legacyApi!, changeOrigin: false, rewrite: (path: string) => path.replace('/business-targets/v0/product/', '/admin/v1/product/'), configure: (proxy, options) => { managementDiagnostics('v0-business')(proxy, options); proxy.on('proxyRes', response => { delete response.headers['set-cookie']; }); } },
      '/business-targets/v0/auth/': { target: legacyAuth!, changeOrigin: false, rewrite: (path: string) => path.replace('/business-targets/v0/auth/', '/api/'), configure: (proxy, options) => { managementDiagnostics('v0-auth')(proxy, options); proxy.on('proxyRes', response => { delete response.headers['set-cookie']; }); } },
    } : {}),
    "^/api/(?:service-connections(?:/capabilities|/diagnostics|/certificates(?:/[A-Za-z0-9_-]+/download)?|/clients(?:/requests/lookup|/[A-Za-z0-9_-]+(?:/diagnostics|/certificates(?:/generate)?|/tests|/activations|/reconcile|/resume|/restorations|/download)?)?|/authorization(?:/(?:business-to-client|client-to-business))?|/catalog|/requests/lookup|/[0-9a-f-]+(?:/audit|/revisions(?:/[1-9][0-9]*/discard)?|/tests(?:/[0-9a-f-]+)?|/activations|/restorations|/operations/[0-9a-f-]+(?:/reconcile|/resume)?)?)?|admin-auth/(?:config|login/(?:password|token|sms)|sms/challenges|me|profile|logout|reauth)|admin-users(?:/[A-Za-z0-9_.-]+(?:/phone/(?:challenges|confirm(?:/[a-fA-F0-9-]{36})?))?)?)(?:\\?.*)?$": {
      target: process.env.BUSINESS_ADMIN_AUTH_TARGET || "http://127.0.0.1:18086", changeOrigin: false, configure: managementDiagnostics('auth'),
    },
    "/integrations/v1": { target: process.env.BUSINESS_ADMIN_API_TARGET || "http://127.0.0.1:18087", changeOrigin: false, configure: managementDiagnostics('business') },
    "/admin/v1": { target: process.env.BUSINESS_ADMIN_API_TARGET || "http://127.0.0.1:18087", changeOrigin: false, configure: managementDiagnostics('business'), ws: true } } },
};
})
