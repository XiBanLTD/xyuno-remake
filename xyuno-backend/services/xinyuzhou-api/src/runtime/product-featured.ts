import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { PgFeaturedRepository } from '../data/repositories/product-featured.js';
import { withFeatured as enrich } from '../business/product/featured.js';
export function withFeatured<T extends {
    id?: unknown;
    available?: unknown;
}>(client: Database | PoolClient, rows: T[], getId?: (row: T) => unknown) { return enrich(new PgFeaturedRepository(client), rows, getId); }
