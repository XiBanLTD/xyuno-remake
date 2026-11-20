import { readFileSync, realpathSync, statSync, lstatSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import pg, { type PoolClient } from 'pg';
import { catalogDifferences, readCatalog, type Catalog } from '../src/data/migrations/catalog.js';

// This bridge is deliberately not referenced by the runtime migration manifest.
// It accepts only a disposable temporaryPostgres directory and opens its own
// connection, so it can never COMMIT a caller-owned business transaction.
export const localCopyMarker = '.xyuno-local-copy-20261117.json';
export const localCopyPurpose = 'xyuno-local-copy-20261117';
const baseline = JSON.parse(readFileSync(new URL('../backend/migrations/0001-catalog.json', import.meta.url), 'utf8')) as Catalog;
const missingTables = new Set(['dashboard_online_snapshots', 'dashboard_presence', 'dashboard_weight_audits', 'product_usage_events', 'publication_push_weights']);
type State = { core: boolean; product: boolean };
export type LocalCopyUpgradeResult = { core: 'applied' | 'already-complete'; product: 'applied' | 'already-complete' };

export function validateLocalCopyDirectory(socketDirectory: string): string {
    if (!socketDirectory.startsWith('/')) throw Error('Local-copy bridge requires an absolute Unix socket directory; TCP is forbidden');
    const directory = realpathSync(socketDirectory), temporary = realpathSync(tmpdir());
    if (dirname(directory) !== temporary || !/^xyuno-pg-migration-[A-Za-z0-9]+$/.test(basename(directory))) throw Error('Not a temporaryPostgres directory');
    const root = statSync(directory), markerPath = join(directory, localCopyMarker), markerStat = lstatSync(markerPath);
    if (!root.isDirectory() || root.mode & 0o077 || !markerStat.isFile() || markerStat.mode & 0o077) throw Error('Local-copy directory and marker must be private');
    if (process.getuid && (root.uid !== process.getuid() || markerStat.uid !== process.getuid())) throw Error('Local-copy directory and marker must belong to the current user');
    const marker = JSON.parse(readFileSync(markerPath, 'utf8')) as { purpose?: unknown; dataDirectory?: unknown };
    if (marker.purpose !== localCopyPurpose || typeof marker.dataDirectory !== 'string' || realpathSync(marker.dataDirectory) !== realpathSync(join(directory, 'data'))) throw Error('Invalid local-copy marker');
    return directory;
}
function expected(state: State, schema: 'inventory' | 'billing'): Catalog {
    const result = structuredClone(baseline);
    result.tables = result.tables.filter(t => t.schema === schema && (state.product || !missingTables.has(t.name)));
    result.functions = result.functions.filter(f => f.schema === schema && (state.product || f.name !== 'dashboard_weight_audit_immutable'));
    result.sequences = result.sequences.filter(s => s.schema === schema);
    for (const table of result.tables) {
        const absent = table.name === 'conversations' && !state.core ? 'chat_options' : table.name === 'product_tickets' && !state.product ? 'operator_read_at' : null;
        if (absent) {
            table.columns = table.columns.filter(c => c.name !== absent);
            table.constraints = table.constraints.filter(c => !(c.kind === 'n' && c.name === `${table.name}_${absent}_not_null`));
        }
        if (table.name === 'product_tickets' && !state.product) table.indexes = table.indexes.filter(i => i.name !== 'product_tickets_admin_read');
    }
    return result;
}
function differences(before: Catalog, after: Catalog, source: string, target: string): string[] {
    const errors = catalogDifferences(before, after, source, target);
    // This deliberately narrow bridge must not quietly accept additional objects.
    for (const part of ['tables', 'functions', 'sequences'] as const) {
        for (const item of after[part]) {
            if (!before[part].some(x => x.name === item.name && (part !== 'functions' || ('arguments' in x && 'arguments' in item && x.arguments === item.arguments)))) errors.push(`unexpected ${target}.${String(item.name)} ${part}`);
        }
    }
    return errors;
}
async function catalogs(client: PoolClient) {
    await client.query('SET LOCAL search_path=webapp2,public');
    const business = await readCatalog(client, 'webapp2');
    await client.query('SET LOCAL search_path=pg_catalog');
    const billing = await readCatalog(client, 'billing');
    await client.query('SET LOCAL search_path=webapp2,public');
    return { business, billing };
}
function validateState(catalog: Awaited<ReturnType<typeof catalogs>>, state: State): string[] {
    return [...differences(expected(state, 'inventory'), catalog.business, 'inventory', 'webapp2'),
        ...differences(expected(state, 'billing'), catalog.billing, 'billing', 'billing')];
}
async function identifyState(client: PoolClient): Promise<State> {
    const catalog = await catalogs(client);
    // Product cannot precede core; accepting core-only supports an interrupted
    // bridge without undoing the original separate component commit boundaries.
    for (const state of [{ core: true, product: true }, { core: true, product: false }, { core: false, product: false }]) {
        if (!validateState(catalog, state).length) return state;
    }
    throw Error('Local-copy preflight rejected: ' + validateState(catalog, { core: false, product: false }).slice(0, 20).join('; '));
}
async function verifyState(client: PoolClient, state: State): Promise<void> {
    const errors = validateState(await catalogs(client), state);
    if (errors.length) throw Error('Local-copy postflight rejected: ' + errors.slice(0, 20).join('; '));
}
export async function upgradeLocalCopy(socketDirectory: string): Promise<LocalCopyUpgradeResult> {
    const directory = validateLocalCopyDirectory(socketDirectory);
    const pool = new pg.Pool({ host: directory, port: 5432, user: 'postgres', database: 'postgres', max: 1, application_name: localCopyPurpose });
    const client = await pool.connect().catch(async error => { await pool.end(); throw error; });
    let transaction = false;
    try {
        const { rows: [server] } = await client.query<{ address: string | null; database: string; data: string }>("SELECT inet_server_addr() AS address,current_database() AS database,current_setting('data_directory') AS data");
        if (server.address !== null || server.database !== 'postgres' || realpathSync(server.data) !== realpathSync(join(directory, 'data'))) throw Error('Connected server is not the marked disposable local copy');
        await client.query("SELECT pg_advisory_lock(hashtextextended('webapp2:migrations',0))");
        const result: LocalCopyUpgradeResult = { core: 'already-complete', product: 'already-complete' };
        for (const component of ['core', 'product'] as const) {
            await client.query('BEGIN'); transaction = true;
            const state = await identifyState(client);
            if (!state[component]) {
                const sql = readFileSync(new URL(`../backend/migrations/local-copy-20261117-${component}.sql`, import.meta.url), 'utf8');
                await client.query(sql);
                state[component] = true;
                result[component] = 'applied';
            }
            await verifyState(client, state);
            await client.query('COMMIT'); transaction = false;
        }
        return result;
    } catch (error) {
        if (transaction) await client.query('ROLLBACK');
        throw error;
    } finally {
        // Destroy the dedicated session, releasing its coordination advisory lock.
        client.release(true);
        await pool.end();
    }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    if (process.argv.length !== 3) throw Error('Usage: bun scripts/local-copy-upgrade.ts /private/.../xyuno-pg-migration-XXXXXX');
    console.log(JSON.stringify(await upgradeLocalCopy(process.argv[2])));
}
