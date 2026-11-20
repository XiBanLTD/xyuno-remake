import type { PoolClient } from 'pg';
import type { Database } from '../database.js';
import type { ProductDispatchScope, ProductDispatchUnit } from '../../business/ports/product-dispatch.js';
export class PgProductDispatchUnit implements ProductDispatchUnit {
    constructor(private readonly db: Database, private readonly scope: (connection: Database | PoolClient) => ProductDispatchScope) { }
    read<T>(operation: (scope: ProductDispatchScope) => Promise<T>): Promise<T> { return operation(this.scope(this.db)); }
    transaction<T>(operation: (scope: ProductDispatchScope) => Promise<T>, snapshot?: boolean): Promise<T> { return this.db.transaction(client => operation(this.scope(client)), { readOnlySnapshot: snapshot }); }
}
