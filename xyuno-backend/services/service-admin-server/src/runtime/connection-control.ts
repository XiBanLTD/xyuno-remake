import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { TLSSocket } from 'node:tls';
import { isIP } from 'node:net';
import type { Pool } from 'pg';
import { ConnectionError, validateCatalog } from '../business/connection-profiles.js';
import { ServiceConnections } from '../business/service-connections.js';
import { PgConnections } from '../data/service-connections.js';

export interface ConnectionControlOptions {
  catalogFile: string;
  listener?: { host: string; port: number; certFile: string; keyFile: string; agentCaFile: string };
}
export function configuredConnections(db: Pool, options: ConnectionControlOptions) {
  return new ServiceConnections(
    validateCatalog(JSON.parse(readFileSync(options.catalogFile, 'utf8'))),
    new PgConnections(db)
  );
}
export function createConnectionControl(db: Pool, options: ConnectionControlOptions) {
  const service = configuredConnections(db, options),
    catalog = service.catalog;
  const listener = options.listener;
  if (!listener) throw Error('A dedicated service connection control listener is required');
  if (!isIP(listener.host) || !Number.isInteger(listener.port) || listener.port < 1 || listener.port > 65535)
    throw Error('Invalid service connection control listener');
  const server = createServer(
    {
      cert: readFileSync(listener.certFile),
      key: readFileSync(listener.keyFile),
      ca: readFileSync(listener.agentCaFile),
      requestCert: true,
      rejectUnauthorized: true,
      minVersion: 'TLSv1.3'
    },
    async (req, res) => {
      const send = (status: number, value: unknown) => {
        res.writeHead(status, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          Connection: 'close'
        });
        res.end(JSON.stringify(value));
      };
      try {
        const socket = req.socket as TLSSocket;
        const fingerprint = socket.getPeerCertificate().fingerprint256?.replaceAll(':', '').toLowerCase();
        const node = socket.authorized && catalog.nodes.find((n) => n.fingerprint256 === fingerprint);
        if (!node) {
          send(403, { error: 'unregistered_peer' });
          return;
        }
        const prefix = '/internal/v1/service-connection-agent/';
        if (req.method === 'GET' && req.url === prefix + 'commands') {
          send(200, await service.commands(node.node_id));
          return;
        }
        if (req.method === 'POST' && req.url === prefix + 'reports') {
          if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
            send(415, { error: 'invalid_media' });
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > 8192) {
              send(413, { error: 'report_too_large' });
              return;
            }
            chunks.push(Buffer.from(chunk));
          }
          send(200, await service.report(node.node_id, JSON.parse(Buffer.concat(chunks).toString('utf8'))));
          return;
        }
        send(404, { error: 'not_found' });
      } catch (error) {
        if (error instanceof ConnectionError || error instanceof SyntaxError) {
          send(400, { error: 'invalid_report' });
          return;
        }
        send(503, { error: 'control_unavailable' });
      }
    }
  );
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  const ready = new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(listener.port, listener.host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  return {
    service,
    ready,
    close: async () => {
      if (!server.listening) return;
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections();
      });
    }
  };
}
