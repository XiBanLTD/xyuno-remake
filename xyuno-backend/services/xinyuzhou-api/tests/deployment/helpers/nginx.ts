import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import { once } from 'node:events';

export async function freePort() {
  const server = http.createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = (server.address() as any).port; await new Promise<void>(resolve => server.close(() => resolve())); return port as number;
}
export async function nginxProxy(upstreams: string[], port: number, probe?: string, internal?: {port:number; upstreams:string[]}) {
  const executable = process.env.XYUNO_TEST_NGINX;
  if (!executable) throw Error('XYUNO_TEST_NGINX must name an explicit real nginx binary');
  const directory = mkdtempSync(join(tmpdir(), 'xyuno-real-nginx-'));
  const config = join(directory, 'nginx.conf'), cert = join(directory, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost', '-keyout', join(directory, 'key.pem'), '-out', cert], { stdio: 'pipe' });
  const ca = readFileSync(cert);
  const directives = `proxy_http_version 1.1; proxy_set_header Host $http_host; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection $connection_upgrade; proxy_set_header X-Forwarded-For $remote_addr; proxy_set_header X-Forwarded-Proto $scheme; proxy_buffering off; proxy_cache off; proxy_next_upstream off; proxy_read_timeout 300s; proxy_send_timeout 300s;`;
  // Entire config and all temporary paths belong to this isolated process.
  const write = (targets: string[]) => writeFileSync(config, `daemon off; master_process off; pid "${directory}/nginx.pid"; error_log "${directory}/error.log" info;
events { worker_connections 128; }
http { log_format acceptance '$request_method $uri $status $upstream_addr'; access_log "${directory}/access.log" acceptance;
client_body_temp_path "${directory}/body"; proxy_temp_path "${directory}/proxy";
map $http_upgrade $connection_upgrade { default upgrade; '' close; }
${internal ? `upstream case_clients { ${internal.upstreams.map(x=>'server '+new URL(x).host+';').join(' ')} }
server { listen 127.0.0.1:${internal.port}; location /internal/v1/ { proxy_pass http://case_clients; ${directives} } location / { return 404; } }` : ''}
upstream clients { ${targets.map(x => `server ${new URL(x).host};`).join('\n')} }
${probe ? `upstream probes { server ${new URL(probe).host}; server ${new URL(probe).host}; }` : ''}
server { listen 127.0.0.1:${port} ssl; ssl_certificate "${cert}"; ssl_certificate_key "${directory}/key.pem"; client_max_body_size 15m;
location /webapp2/api/ { rewrite ^/webapp2(/api/.*)$ $1 break; proxy_pass http://clients; ${directives} }
${probe ? `location /probe/ { proxy_pass http://probes/; ${directives} }` : ''}
location / { return 404; }
} }`);
  write(upstreams);
  const syntax = execFileSync(executable, ['-t', '-p', directory, '-c', config], { encoding: 'utf8', stdio: 'pipe' });
  const child = spawn(executable, ['-p', directory, '-c', config], { stdio: ['ignore', 'pipe', 'pipe'] });
  const base = `https://127.0.0.1:${port}`;
  let stopped = false;
  const close = async () => { if (stopped) return; stopped = true; if (child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); } rmSync(directory, { recursive: true, force: true }); };
  try {
    for (let n = 0; ; n++) { try { await tlsRequest(base, '/', ca); break; } catch (error) { if (n > 100 || child.exitCode !== null) throw error; await new Promise(r => setTimeout(r, 30)); } }
  } catch (error) { await close(); throw error; }
  return { child, base, ca, directory, syntax, logs: () => readFileSync(join(directory, 'access.log'), 'utf8'), close };
}
export async function tlsRequest(base: string, path: string, ca: Buffer, method = 'GET', body?: unknown, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: any; text: string }>((resolve, reject) => {
    const req = https.request(base + path, { ca, method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, agent: false }, res => {
      const chunks: Buffer[] = []; res.on('data', c => chunks.push(c)); res.on('error', reject); res.on('end', () => {
        const text = Buffer.concat(chunks).toString(); let result: any = text; try { result = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode!, headers: res.headers, body: result, text });
      });
    });
    req.on('error', reject); req.setTimeout(10000, () => req.destroy(Error('TLS request timed out')));
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
