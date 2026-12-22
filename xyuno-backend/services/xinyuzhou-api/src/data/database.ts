import {archiveOperation} from './case-delivery/context.js';
import pg from 'pg';
import { serialClient } from './serial-client.js';
import { migrateComponent } from './migrations/runner.js';
import { BusinessError } from '../shared/errors.js';
import type { PoolClient, PoolConfig, QueryResultRow } from 'pg';
// Do not turn constraint, syntax or application errors into background retries.
export function databaseError(error: unknown, phase: string): unknown {
    // Drizzle preserves the pg error as cause; inspect it without exposing SQL.
    let current: unknown = error;
    const visited = new Set<unknown>();
    while (current instanceof Error && !visited.has(current)) {
        visited.add(current);
        if ('code' in current || !(current.cause instanceof Error))
            break;
        current = current.cause;
    }
    const problem = typeof current === 'object' && current !== null ? current : {};
    const message = 'message' in problem ? problem.message : undefined;
    if (error instanceof BusinessError)
        return error;
    const code = 'code' in problem && typeof problem.code === 'string' ? problem.code : '';
    // statement_timeout (or a cancelled query) is a request problem, not database unavailability.
    if (code === '57014')
        return new BusinessError(503, 'query_timeout', '查询范围过大，请缩小时间范围或增加筛选条件后重试。');
    const connection = /^(08[A-Z0-9]{3}|57P0[123])$/.test(code) ||
        ['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT'].includes(code) ||
        ['Connection terminated unexpectedly', 'Connection terminated',
            'Connection terminated due to connection timeout'].includes(typeof message === 'string' ? message : '');
    const busy = ['53300', '53400', '55P03', '40001', '40P01'].includes(code) ||
        (phase === 'connect' && message === 'timeout exceeded when trying to connect');
    if (!connection && !busy)
        return error;
    return new BusinessError(503, 'database_unavailable', '数据库暂时繁忙，请稍后查询原请求。', {
        phase, reason: connection ? 'connection_unavailable' : 'resource_busy',
        ...(/^[A-Z0-9]{5}$/.test(code) ? { sql_state: code } : {}),
    });
}
/** pg connection lifecycle retained while domain repositories move to Drizzle. */
export class Database {
    readonly schema: string;
    readonly pool: pg.Pool;
    observeAcquisition?: (elapsedMs:number) => void;
    private readonly initialized: WeakSet<PoolClient>;
    private probe: Promise<boolean> | null = null;
    private readonly connectionConfig: PoolConfig;
    constructor(config: string | PoolConfig, schema = 'webapp2', private readonly applicationName?:string) {
        if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema))
            throw new Error('Invalid business schema');
        this.schema = schema;
        this.initialized = new WeakSet();
        // Four connections unless the composition root passes an explicit max from its connection budget.
        const max = typeof config === 'string' || config.max === undefined ? 4 : config.max;
        if (!Number.isInteger(max) || max < 1 || max > 32)
            throw new Error('Invalid database pool size');
        this.connectionConfig = (typeof config === 'string'
            ? { connectionString: config, max, connectionTimeoutMillis: 5000 }
            : { ...config, max, connectionTimeoutMillis: 5000 });
        this.pool = new pg.Pool(this.connectionConfig);
        // Do not log connection exceptions: a driver error may contain DSN details.
        this.pool.on('error', () => { });
    }
    async connect(): Promise<PoolClient> {
        const acquisitionStarted = this.observeAcquisition ? performance.now() : 0;
        let client: PoolClient;
        try {
            client = await this.pool.connect();
        }
        catch (error) {
            throw databaseError(error, 'connect');
        }
        finally {
            this.observeAcquisition?.(performance.now()-acquisitionStarted);
        }
        try {
            if (!this.initialized.has(client)) {
                // Each Database owns a pool for exactly one validated schema. Bind it
                // before exposing a new connection, including after reconnection.
                await client.query("SELECT set_config('search_path',$1,false)", [`"${this.schema}", public`]);
                if (this.applicationName) await client.query("SELECT set_config('application_name',$1,false)",[this.applicationName]);
                this.initialized.add(client);
            }
            return serialClient(client);
        }
        catch (error) {
            client.release(true);
            throw databaseError(error, 'initialize');
        }
    }
    async migrate() {
        const client = await this.connect();
        try {
            await client.query('BEGIN');
            await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${this.schema}:schema`]);
            await client.query(`CREATE SCHEMA IF NOT EXISTS "${this.schema}"`);
            await client.query(`SET LOCAL search_path TO "${this.schema}", public`);
            await migrateComponent(client, 'core', this.schema);
            await client.query('COMMIT');
        }
        catch (error) {
            await client.query('ROLLBACK');
            throw error;
        }
        finally {
            client.release();
        }
    }
    async transaction<T>(fn: (client: PoolClient) => Promise<T>, { readOnlySnapshot = false, statementTimeoutMs }: {
        readOnlySnapshot?: boolean;
        /** Transaction-local statement_timeout in milliseconds; comes from validated configuration only. */
        statementTimeoutMs?: number;
    } = {}): Promise<T> {
        if (statementTimeoutMs !== undefined && (!Number.isInteger(statementTimeoutMs) || statementTimeoutMs < 1))
            throw new Error('statementTimeoutMs must be a positive integer');
        const client = await this.connect();
        let discard = false;
        try {
            await client.query(readOnlySnapshot ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
            if (statementTimeoutMs !== undefined)
                await client.query(`SET LOCAL statement_timeout = ${statementTimeoutMs}`);
            await client.query(`SET LOCAL search_path TO "${this.schema}", public`);
            const operation = archiveOperation.getStore()?.();
            if (operation && !readOnlySnapshot)
                await client.query("SELECT set_config('xyuno.case_operation',$1,true)", [operation]);
            const result = await fn(client);
            await client.query('COMMIT');
            return result;
        }
        catch (error) {
            try {
                await client.query('ROLLBACK');
            }
            catch {
                discard = true;
            }
            throw databaseError(error, 'transaction');
        }
        finally {
            client.release(discard);
        }
    }
    async query<T extends QueryResultRow = QueryResultRow>(sql: string, args?: unknown[]) {
        const client = await this.connect();
        try {
            return await client.query<T>(sql, args);
        }
        catch (error) {
            throw databaseError(error, 'query');
        }
        finally {
            client.release();
        }
    }
    // A separate bounded connection cannot queue forever behind busy workers.
    // Concurrent readiness requests share one probe and never log driver errors.
    ping(timeoutMs = 750): Promise<boolean> {
        if (this.probe)
            return this.probe;
        const client = new pg.Client({ ...this.connectionConfig, connectionTimeoutMillis: timeoutMs,
            query_timeout: timeoutMs, statement_timeout: timeoutMs });
        client.on('error', () => { });
        let timer: ReturnType<typeof setTimeout> | undefined;
        const operation = (async () => {
            await client.connect();
            await client.query('SELECT 1');
            return true;
        })().catch(() => false);
        this.probe = Promise.race([operation, new Promise<boolean>(resolve => {
                timer = setTimeout(() => resolve(false), timeoutMs);
            })]).finally(async () => {
            clearTimeout(timer);
            await client.end().catch(() => { });
            this.probe = null;
        });
        return this.probe;
    }
    async close() {
        await this.probe;
        return this.pool.end();
    }
}
