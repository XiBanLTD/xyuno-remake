import http, {type Server} from 'node:http';
import assert from 'node:assert/strict';
import type {IncomingHttpHeaders} from 'node:http';

/** One raw HTTP exchange. The request target is sent byte for byte: no URL normalization, no dot-segment removal, no automatic headers. */
export interface Observed {
 status: number;
 headers: IncomingHttpHeaders;
 text: string;
 json: any;
}

export function listen(server: Server): Promise<{origin: string; port: number; close(): Promise<void>}> {
 return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
  const port = (server.address() as {port: number}).port;
  resolve({origin: 'http://127.0.0.1:' + port, port, close: () => new Promise<void>((done, fail) => {
   server.close(error => error ? fail(error) : done());
   server.closeAllConnections();
  })});
 }));
}

export function send(port: number, method: string, target: string, options: {headers?: Record<string, string>; body?: string} = {}): Promise<Observed> {
 return new Promise((resolve, reject) => {
  const request = http.request({host: '127.0.0.1', port, method, path: target, agent: false,
   headers: {Connection: 'close', ...(options.body === undefined ? {} : {'Content-Length': String(Buffer.byteLength(options.body))}), ...options.headers}}, response => {
   const chunks: Buffer[] = [];
   response.on('data', chunk => chunks.push(chunk));
   response.on('end', () => {
    const text = Buffer.concat(chunks).toString('utf8');
    let json: any;
    try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
    resolve({status: response.statusCode!, headers: response.headers, text, json});
   });
   response.on('error', reject);
  });
  request.setTimeout(10000, () => request.destroy(new Error('route characterization request timed out: ' + method + ' ' + target)));
  request.on('error', reject);
  request.end(options.body);
 });
}

export const jsonHeaders = {'Content-Type': 'application/json'};

/** The `{error:{code,message}}` envelope the Client/legacy roles write; undefined when the response is not one. */
export function clientError(observed: Observed): string | undefined {
 return observed.json?.error?.code;
}

/** The `{code,data,message}` envelope the Business Admin role and the internal listener write. */
export function adminCode(observed: Observed): string | undefined {
 return observed.json?.code;
}

/** The headers every failure written through `json()` carries. */
export function assertJsonFailureHeaders(observed: Observed) {
 assert.equal(observed.headers['content-type'], 'application/json; charset=utf-8');
 assert.equal(observed.headers['cache-control'], 'no-store');
 assert.equal(observed.headers['x-content-type-options'], 'nosniff');
}

/**
 * `json()` calls `writeHead` and then `end(body)`, so Node never computes a length: the body is chunked and has no Content-Length.
 * A HEAD response carries neither. A change here means the writer changed, not the route.
 */
export function assertFraming(observed: Observed, head = false) {
 assert.equal(observed.headers['content-length'], undefined);
 assert.equal(observed.headers['transfer-encoding'], head ? undefined : 'chunked');
}
