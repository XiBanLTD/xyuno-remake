import { parseLegacyJson } from '../infrastructure/legacy-json.js';
import { readFileSync } from 'node:fs';
import { createManagementServer, type ManagementServerOptions } from './server.js';
// Explicit opt-in for the isolated compatibility slice. No production defaults,
// no schema creation, no background tasks and no reads of historical secret paths.
if (process.env.SERVICE_ADMIN_READONLY_SLICE !== '1')
    throw Error('Incomplete migration: set SERVICE_ADMIN_READONLY_SLICE=1 only for isolated read-only acceptance');
const filename = process.env.SERVICE_ADMIN_CONFIG;
if (!filename)
    throw Error('SERVICE_ADMIN_CONFIG is required');
const config: unknown = parseLegacyJson(readFileSync(filename, 'utf8'));
if (!config || typeof config !== 'object' || !('postgres' in config) || !('rootToken' in config) || !('bootstrap' in config) || !('secrets' in config))
    throw Error('Explicit isolated service configuration is incomplete');
const app = createManagementServer(config as ManagementServerOptions);
const port = Number(process.env.PORT ?? 18086);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
    throw Error('Invalid PORT');
const host = process.env.SERVICE_ADMIN_HOST || '127.0.0.1';
app.server.listen(port, host, () => console.log('service-admin-server read-only slice on ' + host + ':' + port));
for (const signal of ['SIGTERM', 'SIGINT'] as const)
    process.once(signal, () => { void app.close(); });
