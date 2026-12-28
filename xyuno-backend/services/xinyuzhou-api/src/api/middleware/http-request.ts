import type { RequestHandler } from 'express';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { BusinessHttpPort, IdentifyHttpFailure, HttpFailure } from '../business-http-port.js';
import { ownsHttpPath, type HttpRole } from '../route-policy.js';
import { failureDiagnostic } from './failure-diagnostic.js';
import { allowHeader } from '../internal-envelope.js';

const MAX_BODY = 15 * 1024 * 1024;
class TransportError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
export function json(res: ServerResponse, status: number, body: unknown): void {
  if (!res.headersSent) res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(body));
}
// Keep the existing parser semantics (including empty/primitives/GET/HEAD), rather
// than adopting express.json defaults that change the first reported failure.
async function bodyJson(req: IncomingMessage): Promise<unknown> {
  const maximum = req.url?.startsWith('/api/v1/auth/') ? 8192 : MAX_BODY;
  if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json'))
    throw new TransportError(415, 'invalid_content_type', '请求内容类型须为 application/json。');
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) {
    const bytes: Buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > maximum) throw new TransportError(413, 'request_too_large', '请求内容超过大小限制。');
    chunks.push(bytes);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw new TransportError(400, 'invalid_json', '请求内容不是有效的 JSON。'); }
}
export interface PreparedRequest {
  url: URL;
  body: unknown;
}

export function sendFailure(res: ServerResponse, error: unknown, identifyFailure: IdentifyHttpFailure, role: HttpRole): void {
  const failure: HttpFailure | undefined = error instanceof TransportError ? error : identifyFailure(error);
  if ((failure?.status ?? 500) >= 500) {
    const response = res as ServerResponse & { locals?: Record<string, unknown> };
    if (response.locals) response.locals.failureDiagnostic = failureDiagnostic(error);
  }
  const retryAfter = failure?.details?.retry_after;
  if (typeof retryAfter === 'number' && Number.isSafeInteger(retryAfter) && retryAfter > 0)
    res.setHeader('Retry-After', String(retryAfter));
  const revision = failure?.details?.revision;
  if (role === 'business-admin' && typeof revision === 'number' && Number.isSafeInteger(revision))
    res.setHeader('X-Current-Revision', String(revision));
  // Q13/D3: the permitted methods of a 405 go to the Allow header only, so no body shape changes.
  const allow = allowHeader(failure?.details);
  if (allow) res.setHeader('Allow', allow);
  const { allow: _allow, ...details } = failure?.details ?? {};
  const code = failure?.code ?? 'internal_error';
  const message = failure?.message ?? '操作未完成，请稍后重试。';
  return json(res, failure?.status ?? 500, role === 'business-admin'
    ? { code, data: null, message }
    : { error: { code, message, ...details } });
}

export function prepareHttpRequest(
  role: HttpRole, business: Pick<BusinessHttpPort, 'health'>,
  isDraining: () => boolean, identifyFailure: IdentifyHttpFailure,
): RequestHandler<Record<string, string>, unknown, unknown, unknown, PreparedRequest> {
  const service = role === 'legacy' ? 'xinyuzhou-api' : role + '-server';
  return async (req, res, next) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const path = url.pathname;
      if (path === '/healthz' && req.method === 'GET')
        return json(res, 200, { status: 'ok', service });
      if (path === '/app2-api/health' && req.method === 'GET') {
        const ready = !isDraining() && await business.health();
        return json(res, ready ? 200 : 503, { status: ready ? 'ok' : 'degraded', application: 'xinyuzhou-api', business_available: ready, service: 'independent' });
      }
      if (path === '/readyz' && req.method === 'GET') {
        const ready = !isDraining() && await business.health();
        return json(res, ready ? 200 : 503, { status: ready ? 'ok' : 'degraded', service });
      }
      if (!ownsHttpPath(role, path))
        return sendFailure(res, new TransportError(404, 'not_found', '业务接口不存在。'), identifyFailure, role);
      const body = ['GET', 'HEAD'].includes(req.method) ? {} : await bodyJson(req);
      res.locals.url = new URL(path + url.search, 'http://127.0.0.1');
      res.locals.body = body;
    } catch (error) {
      return sendFailure(res, error, identifyFailure, role);
    }
    next();
  };
}
