import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { PgControlRepository, PgControlUnitOfWork } from '../data/repositories/admin-control.js';
import { ControlService as ControlUseCases, recordAction as record, updateAction as update, updateActionById as updateById } from '../business/admin/control.js';
import type { ActionDetails, ControlAccount } from '../business/ports/admin-control.js';
import { ControlController, type AdminControlRequest } from '../api/admin/control.js';
import { legacyAsync } from '../api/failures.js';
export { taskView, publicTaskStatus } from '../business/admin/control.js';
export function ensureControlSchema(client: PoolClient) { return new PgControlRepository(client).migrate(); }
export function recordAction(client: PoolClient, details: ActionDetails) { return record(new PgControlRepository(client), details); }
export function updateAction(client: PoolClient, id: string, status: string, result: unknown = {}, error: unknown = null) { return update(new PgControlRepository(client), id, status, result, error); }
export function updateActionById(client: PoolClient, id: string, status: string, result: unknown = {}, error: unknown = null) { return updateById(new PgControlRepository(client), id, status, result, error); }
/** Legacy call signatures only; all rules and SQL live in their respective layers. */
export class ControlService {
    private readonly service: ControlUseCases;
    private readonly controller: ControlController;
    constructor(readonly db: Database, { onlineMigration = true } = {}) { this.service = new ControlUseCases(new PgControlUnitOfWork(db)); this.controller = new ControlController(this.service, onlineMigration); }
    migrate() { return this.service.migrate(); }
    effective(account: ControlAccount, capability: string, configuration = '', appId = account.applicationId || '', client: Database | PoolClient = this.db) { return legacyAsync(() => this.service.effective(account, capability, configuration, appId, new PgControlRepository(client))); }
    require(account: ControlAccount, capability: string, configuration = '', appId = account.applicationId || '', client: Database | PoolClient = this.db) { return legacyAsync(() => this.service.require(account, capability, configuration, appId, new PgControlRepository(client))); }
    forAccount(account: ControlAccount, configuration = '', appId = account.applicationId || '') { return legacyAsync(() => this.service.forAccount(account, configuration, appId)); }
    adminHandle(request: AdminControlRequest) { return legacyAsync(() => this.controller.handle(request)); }
}
