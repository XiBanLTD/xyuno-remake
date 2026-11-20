import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from './database.js';

/** Bind typed queries to the existing connection; never starts a transaction. */
export async function withOrm<T>(connection: Database | PoolClient, run: (orm: NodePgDatabase) => Promise<T>): Promise<T> {
    if (!(connection instanceof Database)) return run(drizzle({ client: connection }));
    const client = await connection.connect();
    try { return await run(drizzle({ client })); }
    catch (error) { throw databaseError(error, 'query'); }
    finally { client.release(); }
}
/** Preserve business port row containers without exposing Drizzle types. */
export function rowsResult<T>(rows: T[]): { rows: T[]; rowCount: number } {
    return { rows, rowCount: rows.length };
}
