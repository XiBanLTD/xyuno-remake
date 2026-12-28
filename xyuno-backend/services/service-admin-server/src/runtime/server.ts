import { configuredModelReleaseReferences } from '../infrastructure/model-release-references.js';
import { readFile as readRegistry } from 'node:fs/promises';
import { ModelDelivery, createModelNodeGrantValidator } from '../business/model-delivery.js';
import { PgModelDelivery } from '../data/model-delivery.js';
import { ModelCatalogService } from '../business/model-catalog.js';
import { PgModelCatalogStore } from '../data/model-catalog.js';
import { configuredConnections, type ConnectionControlOptions } from './connection-control.js';
import { AdminAuthService } from '../business/admin-auth.js';
import { PgAuthRepository } from '../data/admin-auth.js';
import { configuredAdminSms } from '../infrastructure/admin-sms.js';
import { AdminPasswords } from '../infrastructure/admin-passwords.js';
import http from 'node:http';
import { createRequire } from 'node:module';
import pg from 'pg';
import type { PoolConfig } from 'pg';
import type { BootstrapConfiguration } from '../ports/bootstrap.js';
import type { CatalogConfiguration } from '../ports/catalog.js';
import { BootstrapService } from '../business/bootstrap.js';
import { InspectionService } from '../business/inspection.js';
import { CatalogService } from '../business/catalog.js';
import { AccountsService } from '../business/accounts.js';
import { PgAccountsRepository } from '../data/accounts-repository.js';
import { AccountsCredentials } from '../infrastructure/accounts-credentials.js';
import { DatabaseInspectionService } from '../business/database-inspection.js';
import { ReadonlyDatabaseInspectionRepository, type InspectionSqlite } from '../data/database-inspection-repository.js';
import { createControlPlane, type ControlPlaneConfiguration } from './control-plane.js';
import { PgBootstrapRepository } from '../data/bootstrap-repository.js';
import { PgSyncRepository } from '../data/sync-repository.js';
import { PgCatalogRepository } from '../data/catalog-repository.js';
import { SqliteSnapshotRepository, type SnapshotDatabase } from '../data/snapshot-repository.js';
import { RootAndDigestCredentials, LegacyResponseCleaner } from '../infrastructure/credentials.js';
import { FileBenchmarkReportRepository } from '../infrastructure/benchmark-report.js';
import { createManagementApp, type ManagementReads } from '../api/app.js';
import { createXinyuzhouServer, type ServerOptions } from 'xinyuzhou-api/runtime/server';
import { ownsHttpPath } from 'xinyuzhou-api/api/route-policy';
import { createReadonlyAudit, type ReadonlyAuditConfiguration } from './readonly-audit.js';
import { createReadonlyViews, type ReadonlyViewsConfiguration } from './readonly-views.js';
export interface ManagementServerOptions {
    modelCatalog?: boolean;
    /** Authority checks are required for publishing; isolated tests must inject explicit fixtures. */
    validateModelReleaseReferences?: (model: Readonly<Record<string, unknown>>) => Promise<import("../ports/model-catalog.js").ModelReleaseVerification | void>;
    serviceConnections?: ConnectionControlOptions;
    control?: ControlPlaneConfiguration;
    readonlyAudit?: ReadonlyAuditConfiguration;
    readonlyViews?: ReadonlyViewsConfiguration;
    /** Explicit Node technical configuration. No fallback to production secrets. */
    technical?: Omit<ServerOptions, 'role'> & { config: NonNullable<ServerOptions['config']> };
    postgres: PoolConfig;
    rootToken: string;
    /** Peers configured to replace X-Forwarded-For with a single client IP. */
    authTrustedProxies?: readonly string[];
    bootstrap: BootstrapConfiguration;
    secrets: readonly string[];
    nowSeconds?: () => number;
    inspection?: {
        benchmarkReportPath: string;
    };
    catalog?: CatalogConfiguration & {
        sqlitePath: string;
        namespace: string;
    };
}
interface SnapshotConnection extends SnapshotDatabase {
    close(): void;
}
export function createManagementServer(options: ManagementServerOptions) {
    if (options.modelCatalog !== undefined && typeof options.modelCatalog !== 'boolean') throw Error('modelCatalog must be a boolean');
    if (options.control && (options.readonlyAudit || options.readonlyViews)) throw Error('Configure either control or independent read-only views, not both');
    const credentials = new RootAndDigestCredentials(options.rootToken);
    // These read-only slices do not initialize schemas or recover/start old tasks.
    let snapshots: SnapshotConnection | undefined;
    if (options.catalog) {
        const { Database } = createRequire(import.meta.url)('bun:sqlite') as {
            Database: new (filename: string, options: {
                readonly: boolean;
            }) => SnapshotConnection;
        };
        snapshots = new Database(options.catalog.sqlitePath, { readonly: true });
    }
    const pool = new pg.Pool({ ...options.postgres, max: 4, connectionTimeoutMillis: 5000 });
    // Idle disconnects must not crash the process; request errors use API mapping.
    // Never log raw connection options or SQL parameters containing credentials.
    pool.on('error', () => console.error('service-admin PostgreSQL idle connection failed'));
    const modelCatalogStore = new PgModelCatalogStore(pool);
    const modelCatalogReady = options.modelCatalog ? modelCatalogStore.initialize() : undefined;
    const principals = new PgBootstrapRepository(pool);
    const legacy = new BootstrapService(principals, credentials, options.bootstrap, options.nowSeconds);
    const adminAuth = new AdminAuthService(new PgAuthRepository(pool), legacy, new AdminPasswords(), options.rootToken, configuredAdminSms(process.env));
    const bootstrap = new BootstrapService(principals, credentials, options.bootstrap, options.nowSeconds, async authorization => {
        const {id,name,role}=await adminAuth.requireSession(authorization); return {id,name,role};
    });
    const accounts = new AccountsService(new PgAccountsRepository(pool), new AccountsCredentials());
    const registry = process.env.MODEL_SYNC_NODES_FILE;
    const readNodes = async () => {
        if (!registry) throw Error("Missing node registry");
        return JSON.parse(await readRegistry(registry, 'utf8'));
    };
    const reads: ManagementReads = { modelCatalog:options.modelCatalog ? new ModelCatalogService(modelCatalogStore, createModelNodeGrantValidator(readNodes), options.validateModelReleaseReferences ?? configuredModelReleaseReferences(process.env)) : undefined, access: accounts, applicationAccess: accounts.applicationAccess.bind(accounts), adminAuth, authTrustedProxies: options.authTrustedProxies };
    if (options.modelCatalog && registry) {
        reads.modelDelivery = new ModelDelivery(new PgModelDelivery(pool),
            readNodes);
    }
    if (options.inspection) {
        reads.inspection = new InspectionService(new PgSyncRepository(pool), new FileBenchmarkReportRepository(options.inspection.benchmarkReportPath));
    }
    if (options.catalog && snapshots) {
        reads.catalog = new CatalogService(new PgCatalogRepository(pool, options.catalog.namespace), new SqliteSnapshotRepository(snapshots, options.catalog.namespace), options.catalog);
        reads.database = new DatabaseInspectionService(new ReadonlyDatabaseInspectionRepository(pool, snapshots as SnapshotConnection & InspectionSqlite));
    }
    const cleaner = new LegacyResponseCleaner([options.rootToken, ...options.secrets]);
    let control: ReturnType<typeof createControlPlane> | undefined;
    let readonlyAudit: ReturnType<typeof createReadonlyAudit> | undefined;
    let readonlyViews: ReturnType<typeof createReadonlyViews> | undefined;
    try {
        if (options.serviceConnections) reads.serviceConnections = configuredConnections(pool, options.serviceConnections);
        if (options.control) { control = createControlPlane(pool, options.control, cleaner); Object.assign(reads, control.reads); }
        if (options.readonlyAudit) { readonlyAudit = createReadonlyAudit(options.postgres, options.readonlyAudit); Object.assign(reads, readonlyAudit.reads); }
        if (options.readonlyViews) { readonlyViews = createReadonlyViews(options.postgres, options.readonlyViews); Object.assign(reads, readonlyViews.reads); reads.access!.view = readonlyViews.accessView; }
    } catch (error) { void readonlyViews?.close(); void readonlyAudit?.close(); void pool.end(); snapshots?.close(); throw error; }
    const localAuthorizationReady = reads.serviceConnections?.authorizations.syncLocal().catch(() => {
        // Keep management available for inspecting committed choices and retrying the projection via GET.
        console.error('service-admin local direct authorization snapshot sync failed; read authorization to retry');
    });
    const ready = Promise.all([modelCatalogReady, control?.ready, readonlyAudit?.ready, readonlyViews?.ready, localAuthorizationReady]).then(() => undefined);
    const management = createManagementApp(bootstrap, cleaner, reads);
    let technical: ReturnType<typeof createXinyuzhouServer> | undefined;
    try {
        if (options.technical) technical = createXinyuzhouServer({ ...options.technical, role: 'service-admin' });
    } catch (error) {
        void (async () => { try { await control?.close(); } finally { await readonlyViews?.close(); await readonlyAudit?.close(); await pool.end(); } })();
        snapshots?.close();
        throw error;
    }
    let draining = false;
    const server = http.createServer(async (req, res) => {
        // Every response of this server, including the ones the technical and management handlers write, must not be sniffed.
        res.setHeader('X-Content-Type-Options', 'nosniff');
        try { await ready; }
        catch {
            res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ error: { message: '管理服务暂时不可用。' } })); return;
        }
        const path = new URL(req.url || '/', 'http://127.0.0.1').pathname;
        if (req.method === 'GET' && (path === '/healthz' || path === '/readyz')) {
            let ready = !draining;
            if (path === '/readyz' && ready) {
                try { await pool.query('SELECT 1'); ready = !technical || await technical.business.health(); }
                catch { ready = false; }
            }
            const healthy = path === '/healthz' || ready;
            res.writeHead(healthy ? 200 : 503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ status: healthy ? 'ok' : 'degraded', service: 'service-admin-server' }));
            return;
        }
        // Preserve the Node transport, auth and response contract independently
        // from Python's cleaner, origin policy and unsupported-route response.
        if (ownsHttpPath('service-admin', path) && technical) return technical.app(req, res);
        if (path.startsWith('/api/v1/') || path.startsWith('/admin/v1/') || path === '/v1/models' || path === '/v1/chat/completions') {
            res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ error: { code: 'not_found', message: '业务接口不存在。' } }));
            return;
        }
        return management(req, res);
    });
    server.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'));
    // Preserve the old management server admission bound and per-socket timeout.
    server.maxConnections = 24;
    server.setTimeout(30000, socket => socket.destroy());
    return {
        server,
        technical,
        ready,
        close: async () => {
            draining = true;
            if (server.listening)
                await new Promise<void>((resolve, reject) => {
                    const deadline = setTimeout(() => server.closeAllConnections(), 30000);
                    deadline.unref();
                    server.close(error => { clearTimeout(deadline); error ? reject(error) : resolve(); });
                    server.closeIdleConnections();
                });
            try { await control?.close(); await technical?.closeRuntime(); }
            finally { await readonlyViews?.close(); await readonlyAudit?.close(); await pool.end(); snapshots?.close(); }
        },
    };
}
