import { parseLegacyJson } from '../infrastructure/legacy-json.js';
import { readFileSync } from 'node:fs';
import { createManagementServer, type ManagementServerOptions } from './server.js';
// Explicit opt-in for the isolated compatibility slice. No production defaults,
// no schema creation, no background tasks and no reads of historical secret paths.
if (process.env.SERVICE_ADMIN_READONLY_SLICE !== '1' && process.env.SERVICE_ADMIN_MODEL_CATALOG_MODE !== '1')
    throw Error('Incomplete migration: set SERVICE_ADMIN_READONLY_SLICE=1 for isolated read-only acceptance or SERVICE_ADMIN_MODEL_CATALOG_MODE=1 for isolated model catalog acceptance');
const filename = process.env.SERVICE_ADMIN_CONFIG;
if (!filename)
    throw Error('SERVICE_ADMIN_CONFIG is required');
const config: unknown = parseLegacyJson(readFileSync(filename, 'utf8'));
if (!config || typeof config !== 'object' || !('postgres' in config) || !('rootToken' in config) || !('bootstrap' in config) || !('secrets' in config))
    throw Error('Explicit isolated service configuration is incomplete');
const host = process.env.SERVICE_ADMIN_HOST || '127.0.0.1';
const options = config as ManagementServerOptions;
for (const [environment,field] of [
    ['SECURITY_AUDIT_CONTENT_OPERATORS_JSON','securityAuditContentOperators'],
    ['SECURITY_AUDIT_EXPORT_OPERATORS_JSON','securityAuditExportOperators'],
] as const) {
    const raw=process.env[environment];
    if (raw!==undefined) {
        try { options.bootstrap[field]=JSON.parse(raw); }
        catch { throw Error(environment+' must be a JSON operator list'); }
    }
}
if (options.modelCatalog !== undefined && typeof options.modelCatalog !== 'boolean') throw Error('modelCatalog must be a boolean');
if (process.env.SERVICE_ADMIN_READONLY_SLICE === '1' && (options.modelCatalog === true || process.env.SERVICE_ADMIN_MODEL_CATALOG_MODE === '1')) throw Error('Read-only mode cannot enable model catalog writes');
if (process.env.SERVICE_ADMIN_MODEL_CATALOG_MODE === '1') options.modelCatalog = true;
if (options.modelCatalog === true && process.env.SERVICE_ADMIN_MODEL_CATALOG_MODE !== '1') throw Error('Model catalog writes require SERVICE_ADMIN_MODEL_CATALOG_MODE=1');
const localFile = process.env.XYUNO_LOCAL_DIRECT_AUTHORIZATION_SYNC || options.serviceConnections?.localDirectAuthorizationFile;
if (localFile) {
    if (!['127.0.0.1', '::1', 'localhost'].includes(host)) throw Error('Local direct authorization sync requires a loopback management listener');
    if (!options.serviceConnections) throw Error('Local direct authorization sync requires serviceConnections');
    options.serviceConnections.localDirectAuthorizationFile = localFile;
}
const app = createManagementServer(options);
const port = Number(process.env.PORT ?? 18086);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
    throw Error('Invalid PORT');
try { await app.ready; } catch (error) { await app.close(); throw error; }
app.server.listen(port, host, () => console.log('service-admin-server ' + (options.modelCatalog === true ? 'model catalog mode' : 'read-only slice') + ' on ' + host + ':' + port));
for (const signal of ['SIGTERM', 'SIGINT'] as const)
    process.once(signal, () => { void app.close(); });
