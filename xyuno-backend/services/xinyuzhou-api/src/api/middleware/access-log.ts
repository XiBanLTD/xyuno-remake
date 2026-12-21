import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { RequestHandler } from 'express';
import { accessLogPaths } from './access-log-paths.js';

const exactPaths = new Set(accessLogPaths.filter(path => !path.includes(':')));
const dynamicPaths = accessLogPaths.filter(path => path.includes(':')).map(label => ({
  label,
  pattern: new RegExp('^' + label.split('/').map(part => part.startsWith(':') ? '[^/]+' : part).join('/') + '$'),
}));

export function routeLabel(rawPath: string): string {
  // Route dispatchers accept one trailing slash; label it as the same operation.
  const path = rawPath.length > 1 ? rawPath.replace(/\/$/, '') : rawPath;
  if (exactPaths.has(path)) return path;
  return dynamicPaths.find(route => route.pattern.test(path))?.label ?? 'unmatched';
}

const actors = new WeakMap<ServerResponse, { id: string; role: string; tenant_id?: string | null }>();
/** Called once authorization has resolved the admin; unauthenticated requests log without an actor. */
export function recordAccessActor(res: ServerResponse, actor: { id: string; role: string; tenant_id?: string | null }) {
  actors.set(res, actor);
}
export function accessLog(role: 'client' | 'business-admin'): RequestHandler {
  return (req, res, next) => {
    const requestId = randomUUID();
    const started = performance.now();
    const timestamp = new Date().toISOString();
    const method = req.method;
    const apiId = method + ' ' + routeLabel(req.path);
    res.setHeader('X-Request-Id', requestId);

    function record() {
      res.off('finish', record);
      res.off('close', record);
      const status = res.headersSent ? res.statusCode : null;
      const outcome = !res.writableFinished ? 'aborted' :
        status !== null && status >= 500 ? 'server_error' :
        status !== null && status >= 400 ? 'client_error' : 'completed';
      console.log(JSON.stringify({
        event: 'api_access', service: role + '-server', timestamp,
        ...(res.locals.parentRequestId ? { parent_request_id: res.locals.parentRequestId } : {}),
        request_id: requestId, api_id: apiId, method, status, outcome,
        ...(actors.has(res) ? { admin_id: actors.get(res)!.id, admin_role: actors.get(res)!.role, tenant_id: actors.get(res)!.tenant_id ?? null } : {}),
        ...(res.locals.failureDiagnostic ? { failure: res.locals.failureDiagnostic } : {}),
        duration_ms: Math.round((performance.now() - started) * 100) / 100,
      }));
    }
    res.once('finish', record);
    res.once('close', record);
    next();
  };
}
