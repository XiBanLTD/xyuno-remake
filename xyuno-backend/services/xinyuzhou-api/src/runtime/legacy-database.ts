import type { PoolClient } from 'pg';
import { Database } from '../data/database.js';
import { legacyOwned } from '../data/repositories/legacy-owned.js';
import { BusinessError } from '../api/errors.js';
export { Database, databaseError } from '../data/database.js';
export { id } from '../business/product/values.js';
export async function owned(client: Database | PoolClient, account: {
    id: string;
}, table: string, resource: unknown, lock = false) { const row = await legacyOwned(client, account.id, table, resource, lock); if (!row)
    throw new BusinessError(404, 'not_found', '内容不存在或无权访问。'); return row; }
