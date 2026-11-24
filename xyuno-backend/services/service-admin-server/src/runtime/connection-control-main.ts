// Node HTTPS exposes the authenticated peer certificate on the accepted socket.
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { createConnectionControl } from './connection-control.js';
const filename = process.env.SERVICE_ADMIN_CONFIG;
if (!filename) throw Error('SERVICE_ADMIN_CONFIG is required');
const config = JSON.parse(readFileSync(filename, 'utf8'));
if (!config.postgres || !config.serviceConnections)
  throw Error('Service Admin database and service connection configuration are required');
const db = new pg.Pool({ ...config.postgres, max: 4, connectionTimeoutMillis: 5000 });
db.on('error', () => console.error('service connection control database disconnected'));
const control = createConnectionControl(db, config.serviceConnections);
await control.ready;
console.log('Service connection agent control ready');
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.once(signal, () => {
    void (async () => {
      try {
        await control.close();
      } finally {
        await db.end();
      }
    })();
  });
