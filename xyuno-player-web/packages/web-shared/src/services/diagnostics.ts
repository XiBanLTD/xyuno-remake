/**
 * A deliberately small, memory-only diagnostic buffer. It is used by the
 * support form to explain a failed browser action without persisting or
 * uploading request bodies, credentials, prompts, or conversation content.
 */
export type DiagnosticEntry = {
  at: string;
  message: string;
  code?: string;
  route?: string;
  requestId?: string;
};

const MAX_ENTRIES = 20;
const MAX_TEXT = 240;
const entries: DiagnosticEntry[] = [];

function safeText(value: unknown) {
  return String(value ?? '')
    .replace(/bearer\s+[a-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/(?:token|secret|password|api[_-]?key|authorization)[=:]\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(/eyJ[a-z0-9_-]{8,}\.[a-z0-9_-]+\.[a-z0-9_-]+/gi, '[jwt-redacted]')
    .replace(/([?&](?:token|secret|password|api[_-]?key|authorization|access_token|csrf_token)=)[^&#\s]+/gi, '$1[redacted]')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, MAX_TEXT);
}

function currentRoute() {
  if (typeof location === 'undefined') return undefined;
  return `${location.pathname}${location.hash}`.slice(0, 240) || undefined;
}

export function recordDiagnostic(error: unknown, context: { route?: string; requestId?: string } = {}) {
  const value = error as { code?: unknown; message?: unknown; details?: { requestId?: unknown; deliveryKey?: unknown } };
  const message = safeText(value?.message ?? error);
  if (!message) return;
  entries.push({
    at: new Date().toISOString(),
    message,
    code: typeof value?.code === 'string' ? safeText(value.code) : undefined,
    route: safeText(context.route || currentRoute()),
    requestId: safeText(context.requestId || value?.details?.requestId || value?.details?.deliveryKey),
  });
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
}

export function recentDiagnostics(limit = MAX_ENTRIES) {
  return entries.slice(-Math.max(0, Math.min(limit, MAX_ENTRIES))).map((entry) => ({ ...entry }));
}

let installed = false;
export function installDiagnosticListeners() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('error', (event) => {
    recordDiagnostic(event.error || event.message || '浏览器脚本错误');
  });
  window.addEventListener('unhandledrejection', (event) => {
    recordDiagnostic(event.reason || '未处理的异步错误');
  });
}
