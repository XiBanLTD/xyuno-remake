import { PgTaxonomyRepository } from '../taxonomy/repository.js';
import type { Database } from '../database.js';
import { assertCaseSchema, migrateCaseSchema } from './migrations.js';
/** The provisioned archive is permanently bound to one old deployment. */
export async function initializeV0Archive(db:Database,identity:{targetId:string;origin:string;management:string}){
    await migrateCaseSchema(db);
    await db.transaction(async client=>{
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('v0-archive-source',0))");
        await client.query('CREATE TABLE IF NOT EXISTS business_archive.source_identity(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),target_id text NOT NULL,origin text NOT NULL,management text NOT NULL)');
        await client.query('INSERT INTO business_archive.source_identity(singleton,target_id,origin,management) VALUES(true,$1,$2,$3) ON CONFLICT DO NOTHING',[identity.targetId,identity.origin,identity.management]);
        const {rows:[stored]}=await client.query('SELECT target_id,origin,management FROM business_archive.source_identity');
        if(stored.target_id!==identity.targetId||stored.origin!==identity.origin||stored.management!==identity.management) throw Error('v0 archive target identity mismatch');
    });
    await new PgTaxonomyRepository(db).initialize();
}

/** Runtime checks identity without DDL or first-run source rebinding. */
export async function assertV0Archive(db:Database,identity:{targetId:string;origin:string;management:string}) {
    await assertCaseSchema(db);
    const {rows:[stored]}=await db.query<{target_id:string;origin:string;management:string}>('SELECT target_id,origin,management FROM business_archive.source_identity');
    if(!stored || stored.target_id!==identity.targetId || stored.origin!==identity.origin || stored.management!==identity.management) throw Error('v0 archive target identity mismatch');
}
