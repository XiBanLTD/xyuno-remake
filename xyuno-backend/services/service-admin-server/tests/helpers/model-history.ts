import assert from 'node:assert/strict';
import { userInfo } from 'node:os';
import pg from 'pg';
export type HistoryRoute = {
    id: string;
    display_name: string;
    provider_id: string;
    upstream_model: string;
    context_tokens: number;
    output_tokens: number;
    enabled: boolean;
};
export function verifyRouteMapping(source: HistoryRoute[], target: HistoryRoute[]) {
    assert.equal(new Set(source.map(r => r.id)).size, source.length, 'duplicate source routes');
    assert.equal(new Set(target.map(r => r.id)).size, target.length, 'duplicate target routes');
    assert.equal(target.length, source.length, 'missing target routes');
    for (const route of source) {
        const found = target.find(r => r.id === route.id);
        assert.ok(found, 'missing route');
        for (const key of Object.keys(route) as (keyof HistoryRoute)[])
            assert.equal(found[key], route[key], 'route mapping mismatch');
    }
}
const numeric = (v: unknown) => { const n = Number(v); assert.ok(Number.isSafeInteger(n) && n >= 0, 'invalid aggregate or token count'); return n; };
export async function collectHistory(client: pg.Client | pg.PoolClient | pg.Pool, ids: string[]) {
    const { rows: [row] } = await client.query(`WITH target AS (SELECT unnest($1::text[]) id), reserves AS (
      SELECT tenant_id::text tenant_id, user_id::text user_id, metadata->>'request_id' request_id, count(*) reserve_matches
      FROM billing.entries WHERE kind = 'reserve'
      GROUP BY tenant_id::text, user_id::text, metadata->>'request_id'
    ), links AS (
    SELECT b.model, b.price, linkage.*, coalesce(ledger.reserve_matches, 0) reserve_matches
    FROM billing.executions b
    CROSS JOIN LATERAL (
      SELECT count(*) AS matches,
        count(*) FILTER (WHERE p.route_id = b.model) AS matching_model,
        count(*) FILTER (WHERE p.route_id = 'qwen38-flash') AS flash_matches
      FROM webapp2.provider_executions p
      WHERE p.request_id::text = b.request_id::text
        AND EXISTS (
          SELECT 1 FROM webapp2.accounts a
          WHERE a.id::text = p.account_id::text
            AND a.tenant_id::text = b.tenant_id::text
            AND a.upstream_user_id::text = b.user_id::text
        )
    ) linkage
    LEFT JOIN reserves ledger ON ledger.tenant_id = b.tenant_id::text
      AND ledger.user_id = b.user_id::text AND ledger.request_id = b.request_id::text)

    SELECT (SELECT count(*) FROM webapp2.conversations) conversations,
      (SELECT count(*) FROM webapp2.conversations c WHERE EXISTS(SELECT 1 FROM target t WHERE t.id=c.model) OR c.model='qwen3.7-plus') catalog_conversations,
      (SELECT count(*) FROM webapp2.provider_executions) provider_executions,
      (SELECT count(*) FROM webapp2.provider_executions p WHERE EXISTS(SELECT 1 FROM target t WHERE t.id=p.route_id)) catalog_provider_executions,
      (SELECT count(*) FROM billing.prices) prices,
      (SELECT count(*) FROM billing.prices p WHERE EXISTS(SELECT 1 FROM target t WHERE t.id=p.model) OR p.model='qwen3.7-plus') catalog_prices,
      count(*) FILTER(WHERE EXISTS(SELECT 1 FROM target t WHERE t.id=links.model) OR model='qwen3.7-plus') catalog_executions, count(*) executions,
      count(*) FILTER (WHERE reserve_matches = 1) reserve_linked,
      count(*) FILTER (WHERE reserve_matches = 0) reserve_missing,
      count(*) FILTER (WHERE reserve_matches > 1) reserve_ambiguous,
      count(*) FILTER (WHERE model = 'qwen-real' AND reserve_matches = 1) historical_qwen_real_reserve_linked, count(*) FILTER(WHERE matches=0) unmatched,
      count(*) FILTER(WHERE matches=1) exactly_linked, count(*) FILTER(WHERE matches>1) ambiguous,
      count(*) FILTER(WHERE matches=1 AND matching_model=0 AND model<>'qwen-real') model_mismatch,
      count(*) FILTER(WHERE model='qwen-real' AND matches=1 AND flash_matches=1) historical_qwen_real_current_flash, count(*) FILTER(WHERE model='qwen-real' AND matches=0) historical_qwen_real_unmatched, count(*) FILTER(WHERE model='qwen-real' AND matches>1) historical_qwen_real_ambiguous, count(*) FILTER(WHERE model='qwen-real') historical_qwen_real,
      count(*) FILTER(WHERE model='qwen-real' AND matches=1) historical_qwen_real_linked,
      count(*) FILTER(WHERE price IS NULL OR price='null'::jsonb OR price='{}'::jsonb) missing_price_snapshots
    FROM links`, [ids]);
    return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, numeric(v)]));
}
export async function verifyModelHistory(migrate: (routes: HistoryRoute[]) => Promise<HistoryRoute[]>) {
    const client = new pg.Client({ host: '127.0.0.1', port: 5432, database: 'xyuno_95_20261214_1148', user: userInfo().username, password: '', options: '-c default_transaction_read_only=on' });
    await client.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await client.query("SET LOCAL statement_timeout='30s'");
        const { rows } = await client.query(`SELECT r.id,r.display_name,r.provider_id,r.upstream_model,r.context_tokens,r.output_tokens,r.enabled,
      EXISTS(SELECT 1 FROM webapp2.model_providers p WHERE p.id=r.provider_id) provider_present FROM webapp2.model_routes r ORDER BY r.id`);
        const routes: HistoryRoute[] = rows.map(({ provider_present, ...r }) => { assert.equal(provider_present, true, 'missing provider'); return { ...r, context_tokens: numeric(r.context_tokens), output_tokens: numeric(r.output_tokens) }; });
        assert.ok(routes.length > 0, 'empty historical catalog');
        const before = await collectHistory(client, routes.map(r => r.id));
        assert.equal(before.catalog_conversations, before.conversations, 'conversation catalog gap');
        assert.equal(before.catalog_provider_executions, before.provider_executions, 'provider catalog gap');
        assert.equal(before.catalog_prices, before.prices, 'price catalog gap');
        assert.equal(before.catalog_executions + before.historical_qwen_real, before.executions, 'unknown billing model');
        assert.equal(before.missing_price_snapshots, 0, 'price snapshot gaps');
        assert.equal(before.reserve_linked, before.executions, 'billing reserve linkage gap');
        assert.equal(before.historical_qwen_real_reserve_linked, before.historical_qwen_real, 'historical billing reserve linkage gap');
        const actual = await migrate(routes);
        verifyRouteMapping(routes, actual);
        const after = await collectHistory(client, actual.map(r => r.id));
        assert.deepEqual(after, before, 'history aggregates changed');
        return { routes: routes.length, ...after };
    }
    finally {
        try {
            await client.query('ROLLBACK');
        }
        finally {
            await client.end();
        }
    }
}
