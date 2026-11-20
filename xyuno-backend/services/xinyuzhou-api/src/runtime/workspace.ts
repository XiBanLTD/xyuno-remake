import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { PgWorkspaceRepository } from '../data/repositories/workspace.js';
import { importWorkspace as importUseCase } from '../business/workspace/import.js';
import { exportWorkspace as exportUseCase } from '../business/workspace/export.js';
import { legacyAsync } from '../api/failures.js';
export function importWorkspace(client: PoolClient, account: {
    id: string;
    tokenHash: string;
}, legacy: unknown) { return legacyAsync(() => importUseCase(new PgWorkspaceRepository(client), account, legacy)); }
export function exportWorkspace(db: Database, accountId: string) { return legacyAsync(() => exportUseCase({ transaction: run => db.transaction(client => run(new PgWorkspaceRepository(client))) }, accountId)); }
