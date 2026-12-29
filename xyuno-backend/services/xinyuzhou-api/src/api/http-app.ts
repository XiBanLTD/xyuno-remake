import express from 'express';
import { accessLog } from './middleware/access-log.js';
import { json, prepareHttpRequest, sendFailure, type PreparedRequest } from './middleware/http-request.js';
import type { Request, Response } from 'express';
import type { BusinessHttpPort, IdentifyHttpFailure } from './business-http-port.js';
import type { HttpRole } from './route-policy.js';

function accepted(result: unknown): boolean {
  return typeof result === 'object' && result !== null && 'task_id' in result && !!result.task_id &&
    'status' in result && (result.status === 'pending' || result.status === 'running');
}
export function createHttpApp(business: Pick<BusinessHttpPort, 'health' | 'route'>, identifyFailure: IdentifyHttpFailure, role: HttpRole = 'legacy', isDraining: () => boolean = () => false, exposure?: (path:string,body:unknown)=>void,
  notifications?: ReadonlyMap<string, (req: Request, res: Response) => Promise<void>>) {
  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  app.set('trust proxy', false);
  app.set('query parser', false);
  if (role === 'client' || role === 'business-admin') app.use(accessLog(role));
  // Payment notifications are signed byte-for-byte, so they are read raw, before the JSON preparation and without a login.
  // Only the exact path matches: a query string, an encoded or extended path never reaches the handler.
  if (notifications?.size && (role === 'client' || role === 'legacy')) app.use((req, res, next) => {
    const handler = req.method === 'POST' ? notifications.get(req.url) : undefined;
    return handler && !isDraining() ? void handler(req, res) : next();
  });
  app.use(prepareHttpRequest(role, business, isDraining, identifyFailure));
  // A terminal middleware preserves exact method/path routing during the domain
  // migration: Express must not auto-answer HEAD/OPTIONS or normalize paths.
  app.use(async (req, res: Response<unknown, PreparedRequest>) => {
    try {
      const result = await business.route(req, res.locals.url, res.locals.body, res);
      if (res.writableEnded || res.destroyed) return;
      if (Buffer.isBuffer(result)) {
        res.writeHead(200, { 'Content-Type': 'image/webp', 'Content-Length': result.length,
          'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Resource-Policy': 'same-origin' });
        res.end(result); return;
      }
      const status = req.method === 'POST' && accepted(result) ? 202 : 200;
      if(exposure && req.method==='GET') res.once('finish',()=>{if(res.statusCode===200) exposure(res.locals.url.pathname,result);});
      return json(res, status, role === 'business-admin'
        ? { code: 'ok', data: result ?? null, message: status === 202 ? '已受理' : '成功' }
        : result);
    } catch (error) {
      return sendFailure(res, error, identifyFailure, role);
    }
  });
  return app;
}
