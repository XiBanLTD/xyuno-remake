import { PgTaxonomyRepository } from '../data/taxonomy/repository.js';
import { pathToFileURL } from 'node:url';
import { PgPromptRepository } from '../data/prompts.js';
import { PgModelConnectionRepository } from '../data/model-connections.js';
import { PgModelCallerRepository } from '../data/model-callers.js';
import { Database } from '../data/database.js';
import { migrateCaseSchema, checkCaseRollback } from '../data/cases/migrations.js';

export async function migrateBusinessCases(connection: string) {
    const db = new Database(connection, 'public');
    try {
        await migrateCaseSchema(db);
        await new PgTaxonomyRepository(db).initialize();
        await new PgPromptRepository(db).initialize();
        await new PgModelConnectionRepository(db).initialize();
        await new PgModelCallerRepository(db).initialize();
    }
    finally { await db.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const connection = process.env.BUSINESS_ADMIN_DATABASE_URL;
    if (!connection) throw Error('BUSINESS_ADMIN_DATABASE_URL is required');
    if(process.argv[2]==='--check-rollback') {
        const db=new Database(connection,'public');
        try {console.log(JSON.stringify(await checkCaseRollback(db)));}
        finally {await db.close();}
    } else if(process.argv.length===2) await migrateBusinessCases(connection);
    else throw Error('Usage: migrate [--check-rollback]');
}
