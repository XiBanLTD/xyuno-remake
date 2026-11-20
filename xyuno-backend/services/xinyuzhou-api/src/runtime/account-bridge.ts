import type { PoolClient } from 'pg';
import { AccountsService, AccountError } from '../business/accounts/service.js';
import { PgAccountsRepository } from '../data/repositories/accounts.js';
import { BusinessError } from '../api/errors.js';
export function accountService(client: PoolClient) { return new AccountsService(new PgAccountsRepository(client)); }
export async function accountResult<T>(operation: () => Promise<T>): Promise<T> {
    try {
        return await operation();
    }
    catch (error) {
        if (error instanceof AccountError)
            throw new BusinessError(error.code === 'not_found' ? 404 : error.code === 'revision_conflict' ? 409 : 400, error.code, error.message, error.details);
        throw error;
    }
}
