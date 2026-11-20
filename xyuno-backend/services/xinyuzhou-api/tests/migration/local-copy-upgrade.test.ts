import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { temporaryPostgres } from '../helpers/postgres.mjs';
import { controlSchema } from '../../src/data/repositories/admin-control-schema.ts';
import { upgradeLocalCopy, localCopyMarker, localCopyPurpose } from '../../scripts/local-copy-upgrade.ts';
const read = (path: string) => readFileSync(new URL('../../backend/' + path, import.meta.url), 'utf8');

test('local copy bridge rejects TCP and only adds known gaps in separately committed components', async () => {
    await assert.rejects(() => upgradeLocalCopy('127.0.0.1'), /absolute Unix socket/);
    const temp = temporaryPostgres();
    const client = new pg.Client(temp.config);
    try {
        await client.connect();
        await assert.rejects(() => upgradeLocalCopy(temp.config.host), /ENOENT/);
        writeFileSync(join(temp.config.host, localCopyMarker), JSON.stringify({ purpose: localCopyPurpose, dataDirectory: join(temp.config.host, 'data') }), { mode: 0o600 });
        await client.query('CREATE SCHEMA webapp2; SET search_path=webapp2,public');
        await client.query(read('db/schema.sql').replace("ALTER TABLE conversations ADD COLUMN IF NOT EXISTS chat_options jsonb NOT NULL DEFAULT '{}';", ''));
        await client.query(read('auth/email-schema.sql'));
        await client.query(read('billing/002_billing.sql'));
        await client.query(read('product/schema.sql').split('-- Dashboard telemetry')[0]
            .replace('ALTER TABLE product_tickets ADD COLUMN IF NOT EXISTS operator_read_at timestamptz;', '')
            .replace('CREATE INDEX IF NOT EXISTS product_tickets_admin_read ON product_tickets(operator_read_at,created_at,id);', ''));
        for (const sql of controlSchema) await client.query(sql);
        await client.query(read('migrations/0001-browser-sessions.sql'));
        await client.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES ('preserved','tenant','user')");
        const before = (await client.query('SELECT * FROM accounts')).rows;
        const oid = (await client.query("SELECT 'webapp2.accounts'::regclass::oid AS oid")).rows;
        // Refuse unrelated drift before any additive DDL is allowed.
        await client.query('ALTER TABLE accounts ADD COLUMN unexpected text');
        await assert.rejects(() => upgradeLocalCopy(temp.config.host), /preflight rejected/);
        assert.equal((await client.query("SELECT count(*)::integer AS n FROM information_schema.columns WHERE table_schema='webapp2' AND table_name='conversations' AND column_name='chat_options'")).rows[0].n, 0);
        await client.query('ALTER TABLE accounts DROP COLUMN unexpected');
        // Inject a product-stage DDL failure. Core must remain committed and
        // product must roll back, matching the original component boundaries.
        await client.query("CREATE FUNCTION public.test_deny_create_table() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture blocks product CREATE TABLE'; END; $$; CREATE EVENT TRIGGER test_deny_create_table ON ddl_command_start WHEN TAG IN ('CREATE TABLE') EXECUTE FUNCTION public.test_deny_create_table()");
        await assert.rejects(() => upgradeLocalCopy(temp.config.host), /fixture blocks product/);
        assert.equal((await client.query("SELECT count(*)::integer AS n FROM information_schema.columns WHERE table_schema='webapp2' AND table_name='conversations' AND column_name='chat_options'")).rows[0].n, 1);
        assert.equal((await client.query("SELECT count(*)::integer AS n FROM information_schema.columns WHERE table_schema='webapp2' AND table_name='product_tickets' AND column_name='operator_read_at'")).rows[0].n, 0);
        await client.query('DROP EVENT TRIGGER test_deny_create_table; DROP FUNCTION public.test_deny_create_table()');
        assert.deepEqual(await upgradeLocalCopy(temp.config.host), { core: 'already-complete', product: 'applied' });
        assert.deepEqual((await client.query('SELECT * FROM accounts')).rows, before);
        assert.deepEqual((await client.query("SELECT 'webapp2.accounts'::regclass::oid AS oid")).rows, oid);
        const trigger = (await client.query("SELECT oid FROM pg_trigger WHERE tgrelid='webapp2.dashboard_weight_audits'::regclass AND NOT tgisinternal")).rows;
        assert.deepEqual(await upgradeLocalCopy(temp.config.host), { core: 'already-complete', product: 'already-complete' });
        assert.deepEqual((await client.query("SELECT oid FROM pg_trigger WHERE tgrelid='webapp2.dashboard_weight_audits'::regclass AND NOT tgisinternal")).rows, trigger);
        assert.equal((await client.query("SELECT to_regclass('webapp2.__xyuno_migrations') AS journal")).rows[0].journal, null);
    } finally { await client.end(); temp.close(); }
});
