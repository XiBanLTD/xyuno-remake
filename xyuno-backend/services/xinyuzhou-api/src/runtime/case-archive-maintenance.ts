import { Database } from '../data/database.js';
import { stageCaseArchives } from '../data/case-delivery/backfill.js';

// stage is an explicit maintenance-window action; a normal server start only
// checks the stored setting and cannot backfill or enable a database.
const command = process.argv[2];
if (!['stage','status','check-rollback'].includes(command))
    throw Error('Usage: case-archive stage | status | check-rollback');
const url = process.env.CLIENT_DATABASE_URL || process.env.WEBAPP2_DATABASE_URL;
if (!url) throw Error('CLIENT_DATABASE_URL is required');
const db = new Database(url,process.env.XINYUZHOU_SCHEMA||'webapp2');
try {
    if (command==='stage') console.log(JSON.stringify(await stageCaseArchives(db)));
    else {
        const result = await db.transaction(async c=>{
            const {rows:[settings]} = await c.query('SELECT enabled FROM case_archive_settings WHERE singleton');
            const {rows:domains} = await c.query(`SELECT domain,count(*)::text events,
                count(*) FILTER (WHERE acknowledged_at IS NULL)::text pending,
                count(*) FILTER (WHERE acknowledged_at IS NULL AND retry_after='infinity')::text blocked,max(version)::text last_version
                FROM case_archive_outbox GROUP BY domain ORDER BY domain`);
            return {enabled:settings.enabled,domains};
        },{readOnlySnapshot:true});
        console.log(JSON.stringify(result));
        if (command==='check-rollback' && result.domains.some(row=>row.pending!=='0'))
            throw Error('Unacknowledged case archive events must be reconciled before rollback');
    }
} finally {
    await db.close();
}
