import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import { billingSchema } from './billing.js';
import type { BillingOwner } from '../../business/ports/billing.js';
import type { Balances, BenefitPolicy, CardRow, DueTurn, GrantRow, LedgerQuery, LedgerRow, OrderRow, PaidOrderRow, PlayerFacts, PurposePolicy, PurposeRule, TurnReserve, WalletOutcome, WalletRepository, WalletScope, WalletUnit } from '../../business/ports/wallet.js';
const statement = (source: string, values: readonly unknown[] = []) => sql.join(source.split(/(\$\d+)/g).map(part => /^\$\d+$/.test(part) ? sql`${sql.param(values[Number(part.slice(1)) - 1])}` : sql.raw(part)), sql.raw(''));
type Connection = Database | PoolClient;
async function run<T extends Record<string, unknown>>(connection: Connection, query: SQL) {
    if (connection instanceof Database) {
        const client = await connection.connect();
        try { return pgResult(await drizzle({ client }).execute<T>(query)); }
        catch (error) { throw databaseError(error, 'query'); }
        finally { client.release(); }
    }
    return pgResult(await drizzle({ client: connection }).execute<T>(query));
}
const category = `CASE WHEN e.kind='settle' THEN 'consumption' WHEN e.reason='point_expiry' THEN 'expiry' WHEN e.reason ~ 'refund' THEN 'refund'
 WHEN e.reason ~ '(checkin|reward|registration|invite|gift|activity)' THEN 'reward' WHEN e.reason ~ '(purchase|order|recharge|sandbox|cdk)' THEN 'recharge' ELSE 'other' END`;
export class PgWalletRepository implements WalletRepository {
    constructor(private readonly connection: Connection, readonly schema: string) { billingSchema(schema); }
    private q<T extends Record<string, unknown>>(source: string, values: readonly unknown[] = []) { return run<T>(this.connection, statement(source.replace(/\bbilling(?=\.)/g, this.schema), values)); }
    private async call(source: string, values: readonly unknown[]): Promise<WalletOutcome> { return (await this.q<{ value: WalletOutcome }>(`SELECT ${source} value`, values)).rows[0].value; }
    async owner(id: string): Promise<BillingOwner | undefined> {
        const row = (await run<{ tenant_id: string; upstream_user_id: string | null }>(this.connection, statement('SELECT tenant_id,upstream_user_id FROM accounts WHERE id=$1', [id]))).rows[0];
        return row?.upstream_user_id ? [row.tenant_id, row.upstream_user_id] : undefined;
    }
    async latestPurposePrices() {
        return (await this.q<Record<string, unknown>>('SELECT revision,rules,settings,updated_by,effective_at::text FROM billing.purpose_prices ORDER BY revision DESC LIMIT 1')).rows[0] as unknown as PurposePolicy | undefined;
    }
    async savePurposePrices(revision: number, rules: PurposeRule[], settings: PurposePolicy['settings'], actor: string) {
        await this.q('INSERT INTO billing.purpose_prices(revision,rules,settings,updated_by) VALUES($1,$2::jsonb,$3::jsonb,$4)', [revision, JSON.stringify(rules), JSON.stringify(settings), actor]);
    }
    async latestBenefits() {
        return (await this.q<Record<string, unknown>>('SELECT revision,daily_plan,opening,daily,free_rounds,tiers,rewards,updated_by,created_at::text FROM billing.benefit_policies ORDER BY revision DESC LIMIT 1')).rows[0] as unknown as BenefitPolicy | undefined;
    }
    async saveBenefits(revision: number, p: Omit<BenefitPolicy, 'revision'>, actor: string) {
        await this.q('INSERT INTO billing.benefit_policies(revision,daily_plan,opening,daily,free_rounds,tiers,rewards,updated_by) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8)',
            [revision, p.daily_plan, p.opening, p.daily, p.free_rounds, JSON.stringify(p.tiers), JSON.stringify(p.rewards), actor]);
    }
    async lock(key: string) { await run(this.connection, statement('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${this.schema}:${key}`])); }
    async rewardDay() { return (await this.q<{ day: string; resets_at: string }>('SELECT billing.reward_day()::text AS day,billing.next_reset()::text AS resets_at')).rows[0]; }
    async modelPrice(model: string) { return (await this.q<{ mode: string; enabled: boolean }>('SELECT mode,enabled FROM billing.prices WHERE model=$1', [model])).rows[0]; }
    async balances(owner: BillingOwner) { return (await this.q<{ value: Balances }>('SELECT billing.wallet_balances($1,$2) value', owner)).rows[0].value; }
    reserve(i: TurnReserve) {
        return this.call('billing.turn_reserve($1,$2,$3,$4,$5,$6,$7,$8::integer,$9::integer,$10::bigint,$11::bigint,$12::bigint,$13::date,$14::integer,$15::integer,$16)',
            [...i.owner, i.account, i.action, i.intent, i.operation, i.model, i.modelRevision, i.purposeRevision, i.price, i.freePrice, i.generalLimit, i.quotaDay, i.quotaLimit, i.ttlSeconds, i.requestId]);
    }
    end(action: string, outcome: 'settle' | 'release', why: string) { return this.call('billing.turn_end($1,$2,$3)', [action, outcome, why]); }
    defer(action: string, seconds: number) { return this.call('billing.turn_defer($1,$2::integer)', [action, seconds]); }
    async turn(action: string) { return (await this.q<{ value: OrderRow | null }>('SELECT billing.turn_view($1) value', [action])).rows[0].value ?? undefined; }
    async dueTurns(limit: number): Promise<DueTurn[]> {
        return (await this.q<Record<string, unknown>>(`SELECT action_id,account_id,request_id,created_at::text FROM billing.chat_turns WHERE state IN ('reserved','free') AND decided_at IS NULL
            AND deadline<=clock_timestamp() ORDER BY deadline,action_id LIMIT $1`, [limit])).rows as unknown as DueTurn[];
    }
    reconcile(batch: number) { return this.call('billing.turn_reconcile($1::integer)', [batch]); }
    sweepTimed(batch: number) { return this.call('billing.sweep_timed($1::integer)', [batch]); }
    issueTimed(i: Parameters<WalletRepository['issueTimed']>[0]) {
        return this.call('billing.issue_timed($1,$2,$3,$4::bigint,$5,$6::jsonb,$7,$8::bigint,$9::boolean,$10::bigint,$11::integer)',
            [...i.owner, i.operation, i.amount, i.reason, JSON.stringify(i.metadata), i.bucket, i.limit, i.partial, i.quantum, i.revision]);
    }
    adjustFree(owner: BillingOwner, operation: string, amount: number, reason: string, metadata: Record<string, unknown>) {
        return this.call('billing.adjust_free($1,$2,$3,$4::bigint,$5,$6::jsonb)', [...owner, operation, amount, reason, JSON.stringify(metadata)]);
    }
    async freeUsed(account: string, day: string) {
        return Number((await this.q<{ n: number }>(`SELECT count(*)::int n FROM billing.chat_turns WHERE account_id=$1 AND free_quota_day=$2::date AND operation IN ('turn','replace','candidate','rewrite')
            AND (state IN ('charged','free') OR (state='reserved' AND deadline>clock_timestamp()))`, [account, day])).rows[0].n);
    }
    private ledgerFilter = `e.tenant_id=$1 AND e.user_id=$2 AND e.kind NOT IN ('reserve','release')
        AND billing.reward_day(e.created_at)>=$3::date AND billing.reward_day(e.created_at)<$4::date AND ($5='all' OR ${category}=$5)
        AND ($6='' OR ($6='income' AND GREATEST(e.amount,e.free_amount,e.timed_amount,e.timed_general_amount)>0)
          OR ($6='expense' AND LEAST(e.amount,e.free_amount,e.timed_amount,e.timed_general_amount)<0))`;
    async ledger(owner: BillingOwner, query: LedgerQuery): Promise<LedgerRow[]> {
        return (await this.q<{ value: LedgerRow }>(`SELECT jsonb_build_object('id',e.id::text,'kind',e.kind,'category',${category},'reason',e.reason,'amount',e.amount,'free_amount',e.free_amount,
            'timed_amount',e.timed_amount,'timed_general_amount',e.timed_general_amount,'held_change',e.held_change,'created_at',e.created_at,'business_day',billing.reward_day(e.created_at)::text,
            'turn',CASE WHEN t.action_id IS NULL THEN NULL ELSE jsonb_build_object('action_id',t.action_id,'model',t.model,'operation',t.operation,'price',t.price,'free_price',t.free_price,'state',t.state) END) value
            FROM billing.entries e LEFT JOIN billing.chat_turns t ON t.action_id=e.metadata->>'action_id' AND e.reason='chat_turn'
            WHERE ${this.ledgerFilter} AND ($7::bigint IS NULL OR e.id<$7::bigint) ORDER BY e.id DESC LIMIT $8`,
            [...owner, query.from, query.before, query.category, query.direction, query.cursor, query.limit])).rows.map(row => row.value);
    }
    async ledgerDays(owner: BillingOwner, query: Omit<LedgerQuery, 'cursor' | 'limit'>) {
        return (await this.q<Record<string, unknown>>(`SELECT billing.reward_day(e.created_at)::text AS day,count(*)::int AS count,sum(e.amount)::bigint AS amount,sum(e.free_amount)::bigint AS free_amount,
            sum(e.timed_amount)::bigint AS timed_amount,sum(e.timed_general_amount)::bigint AS timed_general_amount FROM billing.entries e WHERE ${this.ledgerFilter}
            GROUP BY 1 ORDER BY 1 DESC`, [...owner, query.from, query.before, query.category, query.direction])).rows as unknown as Awaited<ReturnType<WalletRepository['ledgerDays']>>;
    }
    async heldOrders(account: string) {
        return (await this.q<{ value: OrderRow }>("SELECT to_jsonb(o) value FROM billing.chat_turns o WHERE account_id=$1 AND state='reserved' ORDER BY created_at DESC LIMIT 20", [account])).rows.map(row => row.value);
    }
    async timedGrants(owner: BillingOwner, reason: string, limit: number) {
        return (await this.q<Record<string, unknown>>('SELECT metadata,granted::bigint AS granted,expires_at::text,issued_at::text FROM billing.timed_grants WHERE tenant_id=$1 AND user_id=$2 AND reason=$3 ORDER BY issued_at DESC LIMIT $4', [...owner, reason, limit])).rows as unknown as GrantRow[];
    }
    async turns(account: string, limit: number, cursor: string | null) {
        return (await this.q<{ value: OrderRow }>(`SELECT to_jsonb(o) value FROM billing.chat_turns o WHERE account_id=$1 AND state<>'rejected' AND ($2::timestamptz IS NULL OR created_at<$2::timestamptz)
            ORDER BY created_at DESC LIMIT $3`, [account, cursor, limit])).rows.map(row => row.value);
    }
}
export class PgPlayerFacts implements PlayerFacts {
    constructor(private readonly connection: Connection) { }
    private q<T extends Record<string, unknown>>(source: string, values: readonly unknown[] = []) { return run<T>(this.connection, statement(source, values)); }
    async activeMemberships(accountId: string) {
        return (await this.q<{ product_id: string }>(`SELECT DISTINCT product_id FROM product_entitlements WHERE account_id=$1 AND kind='membership' AND NOT revoked
            AND starts_at<=now() AND (expires_at IS NULL OR expires_at>now())`, [accountId])).rows.map(row => row.product_id);
    }
    async checkedIn(accountId: string, day: string) { return (await this.q('SELECT 1 FROM product_checkins WHERE account_id=$1 AND day=$2::date', [accountId, day])).rows.length > 0; }
    async recordCheckin(accountId: string, day: string, amount: number) {
        await this.q('INSERT INTO product_checkins(account_id,day,amount) VALUES($1,$2::date,$3) ON CONFLICT DO NOTHING', [accountId, day, amount]);
    }
    async paidOrders(accountId: string, limit: number, cursor: string | null, oldest = false) {
        return (await this.q<Record<string, unknown>>(`SELECT id AS order_id,product_id,snapshot,status,paid_at::text,created_at::text FROM product_orders WHERE account_id=$1 AND status='paid'
            AND ($2::timestamptz IS NULL OR paid_at<$2::timestamptz) ORDER BY paid_at ${oldest ? 'ASC' : 'DESC'} LIMIT $3`, [accountId, cursor, limit])).rows as PaidOrderRow[];
    }
    async heldCards(accountId: string, limit: number, offset: number) {
        const rows = (await this.q<{ card: CardRow; total: number }>(`SELECT config->'card' AS card,count(*) OVER()::int AS total FROM product_entitlements
            WHERE account_id=$1 AND NOT revoked AND config->'card'->>'card_id' IS NOT NULL ORDER BY starts_at DESC,id LIMIT $2 OFFSET $3`, [accountId, limit, offset])).rows;
        return { rows: rows.map(({ card }) => ({ card })), total: rows[0]?.total ?? 0 };
    }
    async invited(accountId: string) { return Number((await this.q<{ n: number }>('SELECT count(*)::int n FROM product_invites WHERE inviter_id=$1', [accountId])).rows[0].n); }
    async jobStatus(accountId: string, requestId: string) {
        return (await this.q<{ status: string }>('SELECT status FROM generation_jobs WHERE account_id=$1 AND request_id=$2 ORDER BY created_at DESC LIMIT 1', [accountId, requestId])).rows[0]?.status;
    }
}
export const walletScope = (connection: Connection, schema: string): WalletScope => ({ wallet: new PgWalletRepository(connection, schema), facts: new PgPlayerFacts(connection) });
export class PgWalletUnit implements WalletUnit {
    readonly read: WalletScope;
    constructor(private readonly db: Database, private readonly schema: string) { this.read = walletScope(db, schema); }
    transaction<T>(run: (scope: WalletScope) => Promise<T>) { return this.db.transaction(client => run(walletScope(client, this.schema))); }
}
