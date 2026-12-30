import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import { billingSchema } from './billing.js';
import type { Attempt, ChannelName, HistoryOrder, Locked, Offer, OrderRowView, PayAccount, PayOrder, PaymentRepository, PaymentScope, PaymentUnit, Receipt, ReviewRow } from '../../business/ports/payments.js';
export const statement = (source: string, values: readonly unknown[] = []) => sql.join(source.split(/(\$\d+)/g).map(part => /^\$\d+$/.test(part) ? sql`${sql.param(values[Number(part.slice(1)) - 1])}` : sql.raw(part)), sql.raw(''));
type Connection = Database | PoolClient;
export async function run<T extends Record<string, unknown>>(connection: Connection, query: SQL) {
    if (connection instanceof Database) {
        const client = await connection.connect();
        try { return pgResult(await drizzle({ client }).execute<T>(query)); }
        catch (error) { throw databaseError(error, 'query'); }
        finally { client.release(); }
    }
    return pgResult(await drizzle({ client: connection }).execute<T>(query));
}
/** Hashes PostgreSQL's stored form of the order, not a re-serialised object: what was frozen is what is compared. */
const digest = `sha256(convert_to(jsonb_build_array(o.id,o.product_id,o.snapshot,o.account_id,u.tenant_id,u.upstream_user_id)::text,'UTF8'))`;
const orderColumns = `o.id,o.account_id,o.product_id,o.status,o.payment_mode,o.snapshot,o.created_at::text AS created_at,o.paid_at::text AS paid_at,o.refunded_at::text AS refunded_at`;
const offerColumns = `o.tenant_id,o.sku,o.revision,o.kind,o.name,o.amount_minor,o.base_points,o.first_bonus_points,o.regular_bonus_points,o.days,o.channels,o.enabled,o.updated_by,o.created_at::text AS created_at`;
const currentOffer = `o.revision=(SELECT max(x.revision) FROM payment_offers x WHERE x.tenant_id=o.tenant_id AND x.sku=o.sku)`;
/** The player's "paid" list: delivered, unrefunded, nothing held. `$n` is the boolean that switches it on. */
const paidOnly = (_on: boolean, parameter: string) => `(NOT ${parameter}::boolean OR (o.status='paid' AND o.refunded_at IS NULL AND a.review IS NULL AND r.delivered_at IS NOT NULL))`;
const reviewColumns = `id,account_id,order_id,peer_order_id,kind,channel,evidence,status,conclusion,reason,reviewed_by,created_at::text AS created_at,decided_at::text AS decided_at`;
/** An order that may have been paid or is waiting on a person stops the account's deactivation; an untouched one does not. */
export const unsettledPaymentSql = `SELECT 1 FROM product_orders o JOIN payment_attempts a ON a.order_id=o.id
  CROSS JOIN LATERAL (SELECT EXISTS(SELECT 1 FROM payment_reviews v WHERE v.order_id=o.id AND v.status='pending') AS open_review) w
  WHERE o.account_id=$1 AND o.payment_mode<>'sandbox' AND (w.open_review OR ((a.review IS NULL OR a.review='retry_limit')
    AND ((o.status='pending' AND a.issued_at IS NOT NULL AND a.state NOT IN ('closed','delivered')) OR a.state='received'))) LIMIT 1`;
export class PgPaymentRepository implements PaymentRepository {
    constructor(private readonly connection: Connection, private readonly billing: string) { billingSchema(billing); }
    private q<T extends Record<string, unknown>>(source: string, values: readonly unknown[] = []) { return run<T>(this.connection, statement(source, values)); }
    private async one<T>(source: string, values: readonly unknown[] = []): Promise<T | undefined> { return (await this.q<Record<string, unknown>>(source, values)).rows[0] as unknown as T | undefined; }
    async now() { return (await this.one<{ now: Date }>('SELECT clock_timestamp() AS now'))!.now; }
    async offers(tenant: string) {
        return (await this.q<Record<string, unknown>>(`SELECT DISTINCT ON (o.sku) ${offerColumns} FROM payment_offers o WHERE o.tenant_id IN ($1,'*') AND ${currentOffer} ORDER BY o.sku,(o.tenant_id='*'),o.revision DESC`, [tenant])).rows as unknown as Offer[];
    }
    async offer(tenant: string, sku: string) { return (await this.offers(tenant)).find(o => o.sku === sku); }
    async allOffers(tenant: string | null) {
        return (await this.q<Record<string, unknown>>(`SELECT ${offerColumns} FROM payment_offers o WHERE ($1::text IS NULL OR o.tenant_id=$1) AND ${currentOffer} ORDER BY o.tenant_id,o.sku`, [tenant])).rows as unknown as Offer[];
    }
    async lockOffer(tenant: string, sku: string) {
        await this.q('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`payment-offer:${tenant}:${sku}`]);
        return this.one<Offer>(`SELECT ${offerColumns} FROM payment_offers o WHERE o.tenant_id=$1 AND o.sku=$2 ORDER BY o.revision DESC LIMIT 1`, [tenant, sku]);
    }
    async saveOffer(o: Omit<Offer, 'created_at'>) {
        await this.q(`INSERT INTO payment_offers(tenant_id,sku,revision,kind,name,amount_minor,base_points,first_bonus_points,regular_bonus_points,days,channels,enabled,updated_by)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::text[],$12,$13)`, [o.tenant_id, o.sku, o.revision, o.kind, o.name, o.amount_minor, o.base_points, o.first_bonus_points, o.regular_bonus_points, o.days, `{${o.channels.join(',')}}`, o.enabled, o.updated_by]);
    }
    lockActiveAccount(accountId: string) {
        return this.one<PayAccount>("SELECT id,tenant_id,upstream_user_id,product_status FROM accounts WHERE id=$1 AND product_status='active' FOR UPDATE", [accountId]);
    }
    async accountTenant(accountId: string) { return (await this.one<{ tenant_id: string }>('SELECT tenant_id FROM accounts WHERE id=$1', [accountId]))?.tenant_id; }
    async ownerOf(orderId: string) { return (await this.one<{ account_id: string }>('SELECT account_id FROM product_orders WHERE id=$1', [orderId]))?.account_id; }
    /** Account, order, attempt, receipt: the one order in which every writer takes them. */
    async lock(orderId: string): Promise<Locked | undefined> {
        const owner = await this.one<{ account_id: string }>("SELECT account_id FROM product_orders WHERE id=$1 AND payment_mode IN ('wechat','alipay')", [orderId]);
        if (!owner) return undefined;
        const account = await this.one<PayAccount>('SELECT id,tenant_id,upstream_user_id,product_status FROM accounts WHERE id=$1 FOR UPDATE', [owner.account_id]);
        const order = await this.one<PayOrder>(`SELECT ${orderColumns} FROM product_orders o WHERE o.id=$1 AND o.account_id=$2 FOR UPDATE OF o`, [orderId, owner.account_id]);
        const attempt = await this.one<Attempt>(`SELECT a.*,clock_timestamp() AS now,a.expires_at<=clock_timestamp() AS expired,coalesce(a.due_at<=clock_timestamp(),false) AS due,
            coalesce(a.checked_at>clock_timestamp()-interval '3 seconds',false) AS recent,
            a.source_digest=(SELECT ${digest} FROM product_orders o JOIN accounts u ON u.id=o.account_id WHERE o.id=a.order_id) AS snapshot_matches
            FROM payment_attempts a WHERE a.order_id=$1 FOR UPDATE`, [orderId]);
        if (!account || !order || !attempt) return undefined;
        return { account, order, attempt, receipt: await this.one<Receipt>('SELECT * FROM payment_receipts WHERE order_id=$1 FOR UPDATE', [orderId]) };
    }
    async attemptByNumber(channel: ChannelName, merchant: string, outTradeNo: string) {
        return (await this.one<{ order_id: string }>('SELECT order_id FROM payment_attempts WHERE channel=$1 AND merchant=$2 AND out_trade_no=$3', [channel, merchant, outTradeNo]))?.order_id;
    }
    async history(accountId: string, sku: string, ignore = '') {
        return (await this.q<Record<string, unknown>>(`SELECT o.id,o.status,o.snapshot,o.payment_mode,a.review,
            (o.status='pending' AND a.order_id IS NOT NULL AND (a.state IN ('ready','open') OR (a.channel='alipay' AND a.state='issued')) AND a.token IS NULL AND a.failures=0
              AND a.expires_at>clock_timestamp() AND a.review IS NULL AND r.order_id IS NULL) AS ordinary_pending
            FROM product_orders o LEFT JOIN payment_attempts a ON a.order_id=o.id LEFT JOIN payment_receipts r ON r.order_id=o.id
            WHERE o.account_id=$1 AND o.product_id=$2 AND o.payment_mode<>'sandbox' AND o.id<>$3 ORDER BY o.created_at,o.id`, [accountId, sku, ignore])).rows as unknown as HistoryOrder[];
    }
    async insertOrder(i: { id: string; accountId: string; sku: string; snapshot: unknown; channel: ChannelName }) {
        await this.q('INSERT INTO product_orders(id,account_id,product_id,snapshot,payment_mode) VALUES($1,$2,$3,$4::jsonb,$5)', [i.id, i.accountId, i.sku, JSON.stringify(i.snapshot), i.channel]);
    }
    async insertAttempt(i: { orderId: string; channel: ChannelName; merchant: string; appId: string; outTradeNo: string; total: number; tradeType: string }) {
        // Both the deadline and the first due time are fixed by the database; a never-submitted order is found by it and cancelled.
        await this.q(`INSERT INTO payment_attempts(order_id,channel,merchant,app_id,out_trade_no,total,currency,trade_type,source_digest,expires_at,due_at)
            SELECT o.id,$2,$3,$4,$5,$6,'CNY',$7,${digest},date_trunc('second',now())+interval '15 minutes',date_trunc('second',now())+interval '15 minutes'
            FROM product_orders o JOIN accounts u ON u.id=o.account_id WHERE o.id=$1`, [i.orderId, i.channel, i.merchant, i.appId, i.outTradeNo, i.total, i.tradeType]);
    }
    async claim(orderId: string, token: string, create: boolean) {
        await this.q(`UPDATE payment_attempts SET token=$2::uuid,due_at=clock_timestamp()+interval '20 seconds',
            state=CASE WHEN $3::boolean THEN 'issued' ELSE state END,issued_at=CASE WHEN $3::boolean THEN coalesce(issued_at,clock_timestamp()) ELSE issued_at END WHERE order_id=$1`, [orderId, token, create]);
    }
    async markIssued(orderId: string) {
        await this.q(`UPDATE payment_attempts SET due_at=CASE WHEN issued_at IS NULL THEN clock_timestamp()+interval '15 seconds' ELSE due_at END,
            issued_at=coalesce(issued_at,clock_timestamp()),state=CASE WHEN state='ready' THEN 'issued' ELSE state END WHERE order_id=$1`, [orderId]);
    }
    async schedule(orderId: string, p: { state?: string; codeUrl?: string | null; lastResult: string; soonSeconds: number }) {
        await this.q(`UPDATE payment_attempts SET state=coalesce($2,state),code_url=CASE WHEN $3::boolean THEN $4 ELSE code_url END,token=NULL,failures=0,last_result=$5,
            checked_at=clock_timestamp(),due_at=least(expires_at,clock_timestamp()+($6::integer*interval '1 second')) WHERE order_id=$1`,
            [orderId, p.state ?? null, p.codeUrl !== undefined, p.codeUrl ?? null, p.lastResult, p.soonSeconds]);
    }
    async release(orderId: string, token: string, dueNow: boolean) {
        await this.q('UPDATE payment_attempts SET token=NULL,due_at=CASE WHEN $3::boolean THEN clock_timestamp() ELSE due_at END WHERE order_id=$1 AND token=$2::uuid', [orderId, token, dueNow]);
    }
    async retry(orderId: string, result: string) {
        await this.q(`UPDATE payment_attempts SET token=NULL,checked_at=clock_timestamp(),last_result=$2,due_at=clock_timestamp()+interval '5 seconds'*(1<<least(failures,6)),failures=least(7,failures+1) WHERE order_id=$1`, [orderId, result]);
    }
    async setClosing(orderId: string) { await this.q("UPDATE payment_attempts SET state='closing',code_url=NULL WHERE order_id=$1", [orderId]); }
    async closeAttempt(orderId: string, result: string) {
        await this.q("UPDATE payment_attempts SET state='closed',closed_at=clock_timestamp(),token=NULL,due_at=NULL,code_url=NULL,last_result=$2,checked_at=clock_timestamp() WHERE order_id=$1", [orderId, result]);
    }
    async cancelOrder(orderId: string) { return (await this.q("UPDATE product_orders SET status='cancelled' WHERE id=$1 AND status='pending'", [orderId])).rowCount! > 0; }
    async hold(orderId: string, reason: string, result: string) {
        await this.q(`UPDATE payment_attempts SET review=CASE WHEN review IS NULL OR review='retry_limit' THEN $2 ELSE review END,token=NULL,due_at=NULL,code_url=NULL,
            checked_at=clock_timestamp(),last_result=$3 WHERE order_id=$1`, [orderId, reason, result]);
    }
    async openReview(i: { id: string; accountId: string; orderId: string; peerOrderId: string | null; kind: string; channel: string; evidence: unknown }) {
        return (await this.q(`INSERT INTO payment_reviews(id,account_id,order_id,peer_order_id,kind,channel,evidence) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)
            ON CONFLICT (order_id,kind) WHERE status='pending' DO NOTHING`, [i.id, i.accountId, i.orderId, i.peerOrderId, i.kind, i.channel, JSON.stringify(i.evidence)])).rowCount! > 0;
    }
    async receipt(orderId: string) { return this.one<Receipt>('SELECT * FROM payment_receipts WHERE order_id=$1', [orderId]); }
    async receiptOwner(channel: ChannelName, merchant: string, transactionId: string) {
        return (await this.one<{ order_id: string }>('SELECT order_id FROM payment_receipts WHERE channel=$1 AND merchant=$2 AND transaction_id=$3', [channel, merchant, transactionId]))?.order_id;
    }
    async insertReceipt(i: { orderId: string; channel: ChannelName; merchant: string; transactionId: string; total: number; payerTotal: number | null }) {
        return (await this.q("INSERT INTO payment_receipts(order_id,channel,merchant,transaction_id,total,payer_total,currency) VALUES($1,$2,$3,$4,$5,$6,'CNY') ON CONFLICT DO NOTHING",
            [i.orderId, i.channel, i.merchant, i.transactionId, i.total, i.payerTotal])).rowCount! > 0;
    }
    async setPayerTotal(orderId: string, payerTotal: number) { await this.q('UPDATE payment_receipts SET payer_total=$2 WHERE order_id=$1 AND payer_total IS NULL', [orderId, payerTotal]); }
    async markReceived(orderId: string, dueNow: boolean) {
        await this.q(`UPDATE payment_attempts SET state='received',review=CASE WHEN review='retry_limit' THEN NULL ELSE review END,code_url=NULL,token=NULL,failures=0,last_result='SUCCESS',
            checked_at=clock_timestamp(),due_at=CASE WHEN $2::boolean THEN clock_timestamp() ELSE due_at END WHERE order_id=$1`, [orderId, dueNow]);
    }
    async notification(channel: ChannelName, merchant: string, id: string) {
        return await this.one<{ order_id: string; transaction_id: string }>('SELECT order_id,transaction_id FROM payment_notifications WHERE channel=$1 AND merchant=$2 AND notification_id=$3', [channel, merchant, id]);
    }
    async insertNotification(i: { channel: ChannelName; merchant: string; id: string; orderId: string; transactionId: string; status: string }) {
        await this.q('INSERT INTO payment_notifications(channel,merchant,notification_id,order_id,transaction_id,status) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING', [i.channel, i.merchant, i.id, i.orderId, i.transactionId, i.status]);
    }
    async markDelivered(orderId: string) {
        await this.q('UPDATE payment_receipts SET delivered_at=clock_timestamp() WHERE order_id=$1 AND delivered_at IS NULL', [orderId]);
        await this.q("UPDATE payment_attempts SET state='delivered',token=NULL,due_at=NULL,failures=0 WHERE order_id=$1", [orderId]);
    }
    async markPaid(orderId: string) { await this.q("UPDATE product_orders SET status='paid',paid_at=clock_timestamp() WHERE id=$1", [orderId]); }
    async paidBefore(accountId: string, sku: string, orderId: string) {
        return (await this.q("SELECT 1 FROM product_orders WHERE account_id=$1 AND product_id=$2 AND id<>$3 AND status IN ('paid','refunded') AND payment_mode<>'sandbox' LIMIT 1", [accountId, sku, orderId])).rows.length > 0;
    }
    async extendMembership(i: { id: string; accountId: string; orderId: string; sku: string; days: number; config: Record<string, unknown> }) {
        // A renewal continues the same membership product from where it ends; another tier's term does not stretch it.
        await this.q(`INSERT INTO product_entitlements(id,account_id,order_id,kind,product_id,config,starts_at,expires_at)
            SELECT $1,$2,$3,'membership',$4,$5::jsonb,GREATEST(now(),COALESCE(max(expires_at),now())),GREATEST(now(),COALESCE(max(expires_at),now()))+($6::integer*interval '1 day')
            FROM product_entitlements WHERE account_id=$2 AND kind='membership' AND revoked=false AND product_id=$4`, [i.id, i.accountId, i.orderId, i.sku, JSON.stringify(i.config), i.days]);
    }
    async due(channel: ChannelName, merchant: string, limit: number) {
        return (await this.q<{ order_id: string }>('SELECT order_id FROM payment_attempts WHERE channel=$1 AND merchant=$2 AND due_at<=clock_timestamp() ORDER BY due_at,order_id LIMIT $3', [channel, merchant, limit])).rows.map(r => r.order_id);
    }
    private get view() { return `SELECT ${orderColumns},a.channel AS a_channel,a.state AS a_state,a.review AS a_review,a.expires_at AS a_expires_at,r.delivered_at AS r_delivered_at,r.payer_total AS r_payer_total,r.total AS r_total,
        (SELECT e.amount/1000000 FROM ${this.billing}.entries e WHERE e.tenant_id=u.tenant_id AND e.user_id=u.upstream_user_id AND e.operation_id='adjust:order:'||o.id AND e.kind='credit') AS delivered_points,
        (SELECT jsonb_build_object('starts_at',m.starts_at,'expires_at',m.expires_at) FROM product_entitlements m WHERE m.order_id=o.id) AS membership
        FROM product_orders o JOIN accounts u ON u.id=o.account_id LEFT JOIN payment_attempts a ON a.order_id=o.id LEFT JOIN payment_receipts r ON r.order_id=o.id`; }
    private shape(row: Record<string, unknown>): OrderRowView {
        const { a_channel, a_state, a_review, a_expires_at, r_delivered_at, r_payer_total, r_total, delivered_points, membership, total: _total, ...order } = row as Record<string, unknown> & { total?: number };
        return { ...(order as unknown as PayOrder), attempt: a_channel ? { channel: a_channel, state: a_state, review: a_review, expires_at: a_expires_at } as OrderRowView['attempt'] : null,
            receipt: r_total != null ? { delivered_at: r_delivered_at, payer_total: r_payer_total, total: r_total } as OrderRowView['receipt'] : undefined,
            delivered_total: delivered_points == null ? null : Number(delivered_points), membership: membership as OrderRowView['membership'] };
    }
    async order(accountId: string, orderId: string) {
        const row = await this.one<Record<string, unknown>>(`${this.view} WHERE o.account_id=$1 AND o.id=$2 AND o.payment_mode<>'sandbox'`, [accountId, orderId]);
        return row && this.shape(row);
    }
    async orders(accountId: string, query: { kind: string | null; paid: boolean; limit: number; offset: number }) {
        const rows = (await this.q<Record<string, unknown>>(`${this.view.replace('SELECT o.id', 'SELECT count(*) OVER()::int AS total,o.id')}
            WHERE o.account_id=$1 AND o.payment_mode<>'sandbox' AND ($2::text IS NULL OR o.snapshot->>'kind'=$2)
            AND (NOT $3::boolean OR (o.status='paid' AND o.refunded_at IS NULL AND a.review IS NULL AND r.delivered_at IS NOT NULL))
            ORDER BY o.created_at DESC,o.id DESC LIMIT $4 OFFSET $5`, [accountId, query.kind, query.paid, query.limit + 1, query.offset])).rows;
        return { total: Number(rows[0]?.total ?? 0), items: rows.map(row => this.shape(row)) };
    }
    async orderWindow(accountId: string, query: { window: number; paid: boolean; limit: number; offset: number }) {
        const range = (await this.one<{ from: string; through: string }>(`SELECT ((clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date+1-($1::int+1)*interval '6 months')::date::text AS "from",
            ((clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date-$1::int*interval '6 months')::date::text AS through`, [query.window]))!;
        const rows = (await this.q<Record<string, unknown>>(`${this.view.replace('SELECT o.id', 'SELECT count(*) OVER()::int AS total,o.id')}
            WHERE o.account_id=$1 AND o.payment_mode<>'sandbox' AND ${paidOnly(query.paid, '$2')}
            AND (o.created_at AT TIME ZONE 'Asia/Shanghai')::date BETWEEN $3::date AND $4::date
            ORDER BY o.created_at DESC,o.id DESC LIMIT $5 OFFSET $6`, [accountId, query.paid, range.from, range.through, query.limit + 1, query.offset])).rows;
        const earlier = (await this.q(`SELECT 1 FROM product_orders o LEFT JOIN payment_attempts a ON a.order_id=o.id LEFT JOIN payment_receipts r ON r.order_id=o.id
            WHERE o.account_id=$1 AND o.payment_mode<>'sandbox' AND ${paidOnly(query.paid, '$2')} AND (o.created_at AT TIME ZONE 'Asia/Shanghai')::date<$3::date LIMIT 1`, [accountId, query.paid, range.from])).rowCount! > 0;
        return { ...range, total: Number(rows[0]?.total ?? 0), earlier, items: rows.map(row => this.shape(row)) };
    }
    async firstRechargeOrder(accountId: string, sku: string | null) {
        const row = await this.one<Record<string, unknown>>(`${this.view} WHERE o.account_id=$1 AND ($2::text IS NULL OR o.product_id=$2) AND o.payment_mode<>'sandbox'
            AND o.snapshot->'config'->>'first_recharge'='true' AND (o.status<>'cancelled' OR a.review IS NOT NULL)
            AND NOT EXISTS(SELECT 1 FROM ${this.billing}.entries e WHERE e.tenant_id=u.tenant_id AND e.user_id=u.upstream_user_id AND e.operation_id='adjust:order:'||o.id AND e.metadata->>'first_recharge'='false')
            ORDER BY (o.status='pending' OR a.review IS NOT NULL) DESC,o.created_at,o.id LIMIT 1`, [accountId, sku]);
        return row && this.shape(row);
    }
    async activeMemberships(accountId: string) {
        return (await this.q<Record<string, unknown>>(`SELECT product_id AS sku,min(starts_at)::text AS starts_at,max(expires_at)::text AS expires_at FROM product_entitlements
            WHERE account_id=$1 AND kind='membership' AND revoked=false AND expires_at>clock_timestamp() GROUP BY product_id ORDER BY max(expires_at) DESC,product_id`, [accountId])).rows as unknown as Array<{ sku: string; starts_at: string; expires_at: string }>;
    }
    async reviews(accountId: string) { return (await this.q<Record<string, unknown>>(`SELECT ${reviewColumns} FROM payment_reviews WHERE account_id=$1 ORDER BY created_at DESC,id`, [accountId])).rows as unknown as ReviewRow[]; }
    async review(id: string) { return this.one<ReviewRow>(`SELECT ${reviewColumns} FROM payment_reviews WHERE id=$1`, [id]); }
    async concludeReview(id: string, i: { conclusion: string; reason: string; reviewedBy: string }) {
        return (await this.q("UPDATE payment_reviews SET status='concluded',conclusion=$2,reason=$3,reviewed_by=$4,decided_at=clock_timestamp() WHERE id=$1 AND status='pending'", [id, i.conclusion, i.reason, i.reviewedBy])).rowCount! > 0;
    }
    async unsettled(accountId: string) { return (await this.q(unsettledPaymentSql, [accountId])).rows.length > 0; }
}
export type ScopeFactory = (connection: Connection) => Omit<PaymentScope, 'payments'>;
export class PgPaymentUnit implements PaymentUnit {
    constructor(private readonly db: Database, private readonly billing: string, private readonly rest: ScopeFactory) { }
    private scope(connection: Connection): PaymentScope { return { payments: new PgPaymentRepository(connection, this.billing), ...this.rest(connection) }; }
    async transaction<T>(runner: (scope: PaymentScope) => Promise<T>, options?: { signal?: AbortSignal }) {
        return this.db.transaction(async client => {
            options?.signal?.throwIfAborted();
            await client.query("SET LOCAL lock_timeout='1200ms'; SET LOCAL statement_timeout='2500ms'");
            const result = await runner(this.scope(client));
            options?.signal?.throwIfAborted();
            return result;
        });
    }
    scopeFor(connection: Connection) { return this.scope(connection); }
}
