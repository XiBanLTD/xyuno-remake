import { createRequire } from 'node:module';
import pg, { type PoolConfig } from 'pg';
import { readApplicationAccess, type AccessPageQuery } from '../business/application-access-read.js';
import { DatabaseInspectionService } from '../business/database-inspection.js';
import { InspectionService } from '../business/inspection.js';
import { PgApplicationSkRepository } from '../data/application-sk-repository.js';
import { ReadonlyDatabaseInspectionRepository, type InspectionSqlite } from '../data/database-inspection-repository.js';
import { PgSyncRepository } from '../data/sync-repository.js';
import { FileBenchmarkReportRepository } from '../infrastructure/benchmark-report.js';
import { legacyGuide } from '../infrastructure/legacy-guide.js';
import type { Principal } from '../ports/bootstrap.js';
import type { CatalogConfiguration } from '../ports/catalog.js';
import { CatalogService } from '../business/catalog.js';
import { PgCatalogRepository } from '../data/catalog-repository.js';
import { SqliteSnapshotRepository } from '../data/snapshot-repository.js';
import { SimulatedResourceReads } from '../business/simulated-resources.js';
import { readSimulatedResources } from '../data/simulated-resources.js';

export interface ReadonlyViewsConfiguration {
    sqlitePath: string;
    /** Configure only an existing local benchmark report. */
    benchmarkReportPath?: string;
    simulatedResourcesFile?: string;
    catalog?: CatalogConfiguration & { namespace: string; draftSource?: 'platform' | 'none' };
}

/** Existing local views only; no platform credentials, recovery or background work. */
export function createReadonlyViews(postgres: PoolConfig, config: ReadonlyViewsConfiguration) {
    if (typeof config.sqlitePath !== 'string' || !config.sqlitePath) throw Error('readonlyViews.sqlitePath must name an existing SQLite database');
    const simulatedResources = config.simulatedResourcesFile ? new SimulatedResourceReads(readSimulatedResources(config.simulatedResourcesFile)) : undefined;
    const { Database } = createRequire(import.meta.url)('bun:sqlite');
    const upstream = new Database(config.sqlitePath, { readonly: true }) as InspectionSqlite & { close(): void };
    const pool = new pg.Pool({ ...postgres, max: 1, connectionTimeoutMillis: 5000,
        options: [postgres.options, '-c default_transaction_read_only=on'].filter(Boolean).join(' ') });
    pool.on('error', () => console.error('service-admin read-only views PostgreSQL idle connection failed'));
    const repository = new PgApplicationSkRepository(pool);
    const sync = new PgSyncRepository(pool);
    const inspection = new InspectionService(sync, config.benchmarkReportPath ? new FileBenchmarkReportRepository(config.benchmarkReportPath) : undefined);
    const snapshots = config.catalog ? new SqliteSnapshotRepository(upstream, config.catalog.namespace) : undefined;
    const catalog = config.catalog && snapshots ? new CatalogService(new PgCatalogRepository(pool, config.catalog.namespace, config.catalog.draftSource !== 'none'), snapshots, config.catalog) : undefined;
    let catalogScope: Record<string, unknown> | undefined;
    const ready = (async () => {
        if (!catalog || !snapshots) return;
        const saved = await snapshots.get('catalog', 'all');
        if (!saved) throw Error('Configured catalog namespace has no existing catalog snapshot');
        catalogScope = { source: 'historical_snapshot', readonly: true, namespace: config.catalog!.namespace,
            snapshot_checked_at: saved.checked_at, content_checked_at: saved.data.checked_at ?? saved.checked_at,
            snapshot_catalog_count: Array.isArray(saved.data.items) ? saved.data.items.length : undefined, local_ownership: true,
            configured_sn_count: config.catalog!.configuredSns.length, default_app_code: config.catalog!.defaultAppCode ?? null,
            local_drafts: config.catalog!.draftSource !== 'none' };
    })();
    void ready.catch(() => {});
    return {
        accessView: (actor: Principal, page?: AccessPageQuery) => readApplicationAccess(repository, actor, page),
        reads: {
            database: new DatabaseInspectionService(new ReadonlyDatabaseInspectionRepository(pool, upstream)),
            inspection,
            guide: legacyGuide,
            ...(simulatedResources ? { simulatedResources } : {}),
            ...(catalog ? { catalog: {
                licenses: async (actor: Principal) => ({ ...await catalog.licenses(actor), source_scope: catalogScope }),
                apps: async (actor: Principal, sn?: string) => ({ ...await catalog.apps(actor, sn), source_scope: catalogScope }),
                app: async (actor: Principal, sn: string, code: string) => ({ ...await catalog.app(actor, sn, code), source_scope: catalogScope }),
            } } : {}),
        },
        ready,
        async close() { try { await ready; } catch { /* Release read handles after failed readiness. */ }
            try { await pool.end(); } finally { upstream.close(); } },
    };
}
