import { createRequire } from 'node:module';
import pg, { type PoolConfig } from 'pg';
import { AuditService } from '../business/audit.js';
import { AuditRangeService } from '../business/audit-range.js';
import { PgAndSqliteAuditRepository } from '../data/audit-repository.js';
import { PgAndSqliteAuditRangeRepository } from '../data/audit-range-repository.js';
import type { InspectionSqlite } from '../data/database-inspection-repository.js';
import { platformAuditSources, type PlatformAuditSource } from '../ports/audit.js';

export interface ReadonlyAuditConfiguration {
    platformSources: PlatformAuditSource[];
    /** Existing operations journal, opened read-only. Omit for platform-only audit. */
    sqlitePath?: string;
}

/** Read queries only: no schema initialization, recovery, upstream clients or timers. */
export function createReadonlyAudit(postgres: PoolConfig, config: ReadonlyAuditConfiguration) {
    if (!Array.isArray(config.platformSources) || !config.platformSources.length ||
        config.platformSources.some(source => !platformAuditSources.includes(source)) ||
        new Set(config.platformSources).size !== config.platformSources.length)
        throw Error('readonlyAudit.platformSources must explicitly select supported platform audit sources');
    const pool = new pg.Pool({ ...postgres, max: 1, connectionTimeoutMillis: 5000,
        options: [postgres.options, '-c default_transaction_read_only=on'].filter(Boolean).join(' ') });
    pool.on('error', () => console.error('service-admin read-only audit PostgreSQL idle connection failed'));
    let upstream: (InspectionSqlite & { close(): void }) | undefined;
    try {
        if (config.sqlitePath) {
            const { Database } = createRequire(import.meta.url)('bun:sqlite');
            upstream = new Database(config.sqlitePath, { readonly: true });
        }
    } catch (error) { void pool.end(); throw error; }
    const audit = new AuditService(new PgAndSqliteAuditRepository(pool, upstream, config.platformSources));
    const range = new AuditRangeService(new PgAndSqliteAuditRangeRepository(pool, upstream, config.platformSources));
    const sourceScope = {
        platform_sources: [...config.platformSources],
        excluded_platform_sources: platformAuditSources.filter(source => !config.platformSources.includes(source)),
        upstream_operations: !!upstream,
    };
    const ready = (async () => {
        // Validate explicitly selected sources before accepting requests. Missing sources
        // fail startup instead of disappearing from counts or being initialized here.
        for (const source of config.platformSources) await pool.query(`SELECT 1 FROM platform.${source} LIMIT 0`);
        upstream?.query('SELECT id,action,app_code,sn,status,created_at,result,actor_id FROM operations LIMIT 0').all();
    })();
    void ready.catch(() => {});
    return {
        reads: {
            audit,
            auditRange: { read: async (...args: Parameters<AuditRangeService['read']>) => ({
                ...await range.read(...args), source_scope: sourceScope,
            }) },
        },
        ready,
        async close() {
            try { await ready; } catch { /* Failed readiness still releases both read connections. */ }
            await pool.end();
            upstream?.close();
        },
    };
}
