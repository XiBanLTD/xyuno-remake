import {Database} from '../../../src/data/database.js';
import {migrateCaseSchema} from '../../../src/data/cases/migrations.js';
import {localCaseDatabase} from '../../helpers/case-split-postgres.js';

const runs = Number(process.env.XYUNO_PROPERTY_RUNS ?? 100);
if (!Number.isInteger(runs) || runs < 1) throw new Error('XYUNO_PROPERTY_RUNS must be a positive integer');

/** fast-check parameters: 100 runs by default; XYUNO_PROPERTY_RUNS overrides for local speed-ups. */
export const propertyRuns = {numRuns: runs};

/** One migrated temporary case database shared by every run of a property; dropped afterwards. */
export async function withCaseDatabase<T>(property: (db: Database) => Promise<T>): Promise<T> {
  const fixture = await localCaseDatabase();
  const db = new Database(fixture.config);
  try {
    await migrateCaseSchema(db);
    return await property(db);
  } finally {
    await db.close();
    await fixture.close();
  }
}

/** Empties caller-listed business_archive tables before a run. Table names come from test constants. */
export async function truncate(db: Database, tables: readonly string[]) {
  if (!tables.length) throw new Error('truncate needs at least one table');
  for (const table of tables) if (!/^[a-z_][a-z0-9_]*$/.test(table)) throw new Error('Invalid table name: ' + table);
  await db.query('TRUNCATE ' + tables.map(table => 'business_archive.' + table).join(', ') + ' RESTART IDENTITY CASCADE');
}
