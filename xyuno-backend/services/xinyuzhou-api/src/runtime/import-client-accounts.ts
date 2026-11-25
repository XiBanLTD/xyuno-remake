import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Database } from '../data/database.js';
import { PgUserSummaryStore } from '../data/ingest/user-summaries.js';
import { UserImport } from '../business/ingest/user-import.js';
import { clientAccountPages } from '../api/ingest/client-account-pages.js';
import { assertCaseSchema } from '../data/cases/migrations.js';
/** One-time copy of the Client's existing accounts into Business. Safe to run again: pushed data is never replaced. */
export async function importClientAccounts(connection: string, origin: string, token: string) {
    const db = new Database(connection, 'public');
    try {
        await assertCaseSchema(db);
        return await new UserImport(new PgUserSummaryStore(db), clientAccountPages({ origin, token, timeoutMs: 15000 })).run();
    } finally { await db.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const connection = process.env.BUSINESS_ADMIN_DATABASE_URL, origin = process.env.ADMIN_CLIENT_ORIGIN, tokenFile = process.env.ADMIN_SERVICE_TOKEN_FILE;
    if (!connection || !origin || !tokenFile) throw Error('BUSINESS_ADMIN_DATABASE_URL, ADMIN_CLIENT_ORIGIN and ADMIN_SERVICE_TOKEN_FILE are required');
    console.log(JSON.stringify(await importClientAccounts(connection, origin, readFileSync(tokenFile, 'utf8').trim())));
}
