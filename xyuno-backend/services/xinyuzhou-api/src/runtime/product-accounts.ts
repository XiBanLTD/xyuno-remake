import type { PoolClient } from 'pg';
import { PgProductAccountsRepository } from '../data/repositories/product-accounts.js';
import { ProductAccountsService } from '../business/product/accounts.js';
import type { AccountStatus } from '../business/ports/product-accounts.js';
import { ProductAccountsController, type AccountsReadRequest, type AccountsWriteRequest } from '../api/product/accounts.js';
import { legacyAsync } from '../api/failures.js';
const service = (client: PoolClient) => new ProductAccountsService(new PgProductAccountsRepository(client));
export const betaAccountsRead = (client: PoolClient, input: AccountsReadRequest) => legacyAsync(() => new ProductAccountsController(service(client)).read(input));
export const betaAccountsWrite = (client: PoolClient, input: AccountsWriteRequest) => legacyAsync(() => new ProductAccountsController(service(client)).write(input));
export const changeAccountStatus = (client: PoolClient, actor: {
    id: string;
}, account: AccountStatus, status: string, reason: string) => legacyAsync(() => service(client).change(actor, account, status, reason));
export const recordActivity = (client: PoolClient, account: {
    id: string;
}, body: unknown, now?: number) => legacyAsync(() => service(client).activity(account, body, now));
