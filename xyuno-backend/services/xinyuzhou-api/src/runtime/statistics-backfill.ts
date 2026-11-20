import { Database } from '../data/database.js';

// One short transaction per batch. Row locks serialize the historical read with
// edits/deletes; new writes already maintain their own projections.
const url = process.env.CLIENT_DATABASE_URL || process.env.WEBAPP2_DATABASE_URL;
if (!url) throw Error('CLIENT_DATABASE_URL is required');
const batch = Number(process.argv[2] || 500);
if (!Number.isInteger(batch) || batch < 1 || batch > 5000) throw Error('Batch size must be between 1 and 5000');
const db = new Database(url, process.env.XINYUZHOU_SCHEMA || 'webapp2');
try {
    while (true) {
        const result = await db.transaction(async c => (await c.query('SELECT * FROM backfill_content_measurements($1)',[batch])).rows[0]);
        if (!result) break;
        console.log(JSON.stringify(result));
    }
} finally { await db.close(); }
