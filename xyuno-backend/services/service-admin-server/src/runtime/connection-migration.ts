// Explicit Service Admin metadata migration. The runtime never creates schemas.
import { readFileSync } from 'node:fs';
import pg from 'pg';
const filename = process.env.SERVICE_ADMIN_CONFIG;
if (!filename) throw Error('SERVICE_ADMIN_CONFIG is required');
const { postgres } = JSON.parse(readFileSync(filename, 'utf8'));
if (!postgres || typeof postgres !== 'object')
  throw Error('Service Admin database configuration is required');
const database = new pg.Pool(postgres);
try {
  for (const file of ['006-service-connections.sql','007-service-connection-assets.sql','008-service-connection-agent-identity.sql','009-service-connection-authorizations.sql'])
    await database.query(readFileSync(new URL('../../migrations/'+file, import.meta.url), 'utf8'));
} finally {
  await database.end();
}
