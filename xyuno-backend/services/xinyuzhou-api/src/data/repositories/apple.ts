import type { PoolClient } from 'pg';
import type { Database } from '../database.js';
import { run, statement, PgPaymentRepository, type ScopeFactory } from './payments.js';
import { billingSchema } from './billing.js';
import type { PayAccount, PayOrder } from '../../business/ports/payments.js';
import type { AppleEnvironment, AppleLocked, AppleOffer, AppleOrderRow, AppleOrderView, AppleRepository, AppleScope, AppleUnit, RecordedTransaction } from '../../business/ports/apple.js';
type Connection = Database | PoolClient;
/** The same digest of the stored order that the WeChat and Alipay attempts keep: what was frozen is what is compared. */
const digest = `sha256(convert_to(jsonb_build_array(o.id,o.product_id,o.snapshot,o.account_id,u.tenant_id,u.upstream_user_id)::text,'UTF8'))`;
const orderColumns = `o.id,o.account_id,o.product_id,o.status,o.payment_mode,o.snapshot,o.created_at::text AS created_at,o.paid_at::text AS paid_at,o.refunded_at::text AS refunded_at`;
const appleColumns = `a.*,a.expires_at<=clock_timestamp() AS expired`;
const offerColumns = `o.tenant_id,o.sku,o.revision,o.apple_product_id,o.enabled,o.updated_by,o.created_at::text AS created_at`;
const currentOffer = `o.revision=(SELECT max(x.revision) FROM apple_offers x WHERE x.tenant_id=o.tenant_id AND x.sku=o.sku)`;
export class PgAppleRepository implements AppleRepository {
    constructor(private readonly connection: Connection) { }
    private q<T extends Record<string, unknown>>(source: string, values: readonly unknown[] = []) { return run<T>(this.connection, statement(source, values)); }
    private async one<T>(source: string, values: readonly unknown[] = []): Promise<T | undefined> { return (await this.q<Record<string, unknown>>(source, values)).rows[0] as unknown as T | undefined; }
    async ownerOf(orderId: string) { return (await this.one<{ account_id: string }>("SELECT account_id FROM product_orders WHERE id=$1 AND payment_mode='apple'", [orderId]))?.account_id; }
    /** Account, order, Apple row: the one order in which every writer takes them. */
    async lock(orderId: string): Promise<AppleLocked | undefined> {
        const owner = await this.ownerOf(orderId);
        if (!owner) return undefined;
        const account = await this.one<PayAccount>('SELECT id,tenant_id,upstream_user_id,product_status FROM accounts WHERE id=$1 FOR UPDATE', [owner]);
        const order = await this.one<PayOrder>(`SELECT ${orderColumns} FROM product_orders o WHERE o.id=$1 AND o.account_id=$2 FOR UPDATE OF o`, [orderId, owner]);
        const apple = await this.one<AppleOrderRow>(`SELECT ${appleColumns} FROM apple_orders a WHERE a.order_id=$1 FOR UPDATE`, [orderId]);
        const hash = await this.one<{ digest: Buffer }>(`SELECT ${digest} AS digest FROM product_orders o JOIN accounts u ON u.id=o.account_id WHERE o.id=$1`, [orderId]);
        if (!account || !order || !apple || !hash) return undefined;
        return { account, order, apple, digest: hash.digest };
    }
    async offers(tenant: string) {
        return (await this.q<Record<string, unknown>>(`SELECT DISTINCT ON (o.sku) ${offerColumns} FROM apple_offers o WHERE o.tenant_id IN ($1,'*') AND ${currentOffer} ORDER BY o.sku,(o.tenant_id='*'),o.revision DESC`, [tenant])).rows as unknown as AppleOffer[];
    }
    async offer(tenant: string, sku: string) { return (await this.offers(tenant)).find(o => o.sku === sku); }
    async allOffers(tenant: string | null) {
        return (await this.q<Record<string, unknown>>(`SELECT ${offerColumns} FROM apple_offers o WHERE ($1::text IS NULL OR o.tenant_id=$1) AND ${currentOffer} ORDER BY o.tenant_id,o.sku`, [tenant])).rows as unknown as AppleOffer[];
    }
    async lockOffer(tenant: string, sku: string) {
        await this.q('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`apple-offer:${tenant}:${sku}`]);
        return this.one<AppleOffer>(`SELECT ${offerColumns} FROM apple_offers o WHERE o.tenant_id=$1 AND o.sku=$2 ORDER BY o.revision DESC LIMIT 1`, [tenant, sku]);
    }
    async saveOffer(o: Omit<AppleOffer, 'created_at'>) {
        await this.q('INSERT INTO apple_offers(tenant_id,sku,revision,apple_product_id,enabled,updated_by) VALUES($1,$2,$3,$4,$5,$6)', [o.tenant_id, o.sku, o.revision, o.apple_product_id, o.enabled, o.updated_by]);
    }
    async reusable(accountId: string, sku: string) {
        const row = await this.one<{ id: string; revision: string }>(`SELECT o.id,o.snapshot->'config'->>'revision' AS revision FROM product_orders o JOIN apple_orders a ON a.order_id=o.id
            WHERE o.account_id=$1 AND o.product_id=$2 AND o.payment_mode='apple' AND o.status='pending' AND a.transaction_id IS NULL AND a.delivered_at IS NULL AND a.revoked_at IS NULL
              AND a.review IS NULL AND a.expires_at>clock_timestamp() ORDER BY o.created_at DESC,o.id DESC LIMIT 1`, [accountId, sku]);
        return row && { id: row.id, revision: Number(row.revision) };
    }
    async insertOrder(i: { id: string; accountId: string; sku: string; snapshot: unknown; token: string; bundleId: string; environment: AppleEnvironment; productId: string; ttlSeconds: number }) {
        await this.q("INSERT INTO product_orders(id,account_id,product_id,snapshot,payment_mode) VALUES($1,$2,$3,$4::jsonb,'apple')", [i.id, i.accountId, i.sku, JSON.stringify(i.snapshot)]);
        // The Apple product is read back from the stored snapshot's twin column, and the deadline is fixed by the database's clock.
        return (await this.q(`INSERT INTO apple_orders(order_id,token,bundle_id,environment,product_id,source_digest,expires_at)
            SELECT o.id,$2::uuid,$3,$4,$5,${digest},now()+make_interval(secs=>$6) FROM product_orders o JOIN accounts u ON u.id=o.account_id WHERE o.id=$1`,
            [i.id, i.token, i.bundleId, i.environment, i.productId, i.ttlSeconds])).rowCount === 1;
    }
    async transactionOwner(transactionId: string) { return (await this.one<{ order_id: string }>('SELECT order_id FROM apple_orders WHERE transaction_id=$1', [transactionId]))?.order_id; }
    async lockTransaction(transactionId: string) { await this.q("SELECT pg_advisory_xact_lock(hashtextextended('apple-tx:'||$1,0))", [transactionId]); }
    async record(orderId: string, tx: RecordedTransaction) {
        await this.q(`UPDATE apple_orders SET transaction_id=$2,original_transaction_id=$3,storefront=$4,currency=$5,price=$6,
            purchased_at=CASE WHEN $7::bigint IS NULL THEN NULL ELSE to_timestamp($7::bigint/1000.0) END,received_at=COALESCE(received_at,clock_timestamp()),tx_environment=$8 WHERE order_id=$1`,
            [orderId, tx.transactionId, tx.originalTransactionId, tx.storefront, tx.currency, tx.price, tx.purchasedAtMs, tx.environment]);
    }
    async hold(orderId: string, reason: string) {
        return (await this.one<{ review: string }>('UPDATE apple_orders SET review=COALESCE(review,$2) WHERE order_id=$1 RETURNING review', [orderId, reason]))!.review;
    }
    async holdAll(orderIds: string[], reason: string) {
        const ids = [...new Set(orderIds)].sort();
        await this.q('SELECT order_id FROM apple_orders WHERE order_id=ANY($1::text[]) ORDER BY order_id FOR UPDATE', [`{${ids.join(',')}}`]);
        await this.q('UPDATE apple_orders SET review=COALESCE(review,$2) WHERE order_id=ANY($1::text[])', [`{${ids.join(',')}}`, reason]);
    }
    async markDelivered(orderId: string) { await this.q('UPDATE apple_orders SET delivered_at=clock_timestamp(),failures=0 WHERE order_id=$1', [orderId]); }
    async markRevoked(orderId: string, at: Date | null, reason: number | null) {
        await this.q('UPDATE apple_orders SET revoked_at=COALESCE(revoked_at,COALESCE($2::timestamptz,clock_timestamp())),revocation_reason=COALESCE(revocation_reason,$3) WHERE order_id=$1', [orderId, at, reason]);
    }
    async notification(id: string) { return this.one<{ outcome: string; transaction_id: string | null; order_id: string | null }>('SELECT outcome,transaction_id,order_id FROM apple_notifications WHERE notification_uuid=$1', [id]); }
    async insertNotification(i: { id: string; type: string; subtype: string | null; transactionId: string | null; orderId: string | null; signedAt: Date; outcome: string }) {
        return (await this.q('INSERT INTO apple_notifications(notification_uuid,notification_type,subtype,transaction_id,order_id,signed_at,outcome) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING',
            [i.id, i.type, i.subtype, i.transactionId, i.orderId, i.signedAt, i.outcome])).rowCount! > 0;
    }
    async view(accountId: string, orderId: string): Promise<AppleOrderView | undefined> {
        const order = await this.one<PayOrder>(`SELECT ${orderColumns} FROM product_orders o WHERE o.id=$1 AND o.account_id=$2 AND o.payment_mode='apple'`, [orderId, accountId]);
        const apple = order && await this.one<AppleOrderRow>(`SELECT ${appleColumns} FROM apple_orders a WHERE a.order_id=$1`, [orderId]);
        return order && apple ? { order, apple } : undefined;
    }
    async unfinished(limit: number) {
        return (await this.q<{ order_id: string }>(`SELECT order_id FROM apple_orders WHERE transaction_id IS NOT NULL AND delivered_at IS NULL AND revoked_at IS NULL AND review IS NULL
            AND failures<8 AND COALESCE(checked_at,'-infinity')<=clock_timestamp()-interval '5 seconds'*(1<<least(failures,6)) ORDER BY checked_at NULLS FIRST,order_id LIMIT $1`, [limit])).rows.map(r => r.order_id);
    }
    async touch(orderId: string, failed: boolean) {
        await this.q('UPDATE apple_orders SET checked_at=clock_timestamp(),failures=CASE WHEN $2::boolean THEN least(8,failures+1) ELSE 0 END WHERE order_id=$1', [orderId, failed]);
    }
    async watermark(environment: AppleEnvironment) { return (await this.one<{ at: Date }>('SELECT history_checked_until AS at FROM apple_recovery WHERE environment=$1', [environment]))?.at; }
    async setWatermark(environment: AppleEnvironment, until: Date) {
        await this.q(`INSERT INTO apple_recovery(environment,history_checked_until) VALUES($1,$2)
            ON CONFLICT (environment) DO UPDATE SET history_checked_until=GREATEST(apple_recovery.history_checked_until,EXCLUDED.history_checked_until)`, [environment, until]);
    }
    /** A recorded transaction that is not yet delivered, a held order, or a pending review stops the account's deactivation. */
    async unsettled(accountId: string) {
        return (await this.q(`SELECT 1 FROM product_orders o JOIN apple_orders a ON a.order_id=o.id WHERE o.account_id=$1 AND o.payment_mode='apple'
            AND ((a.transaction_id IS NOT NULL AND a.delivered_at IS NULL AND a.revoked_at IS NULL) OR a.review IS NOT NULL
              OR EXISTS(SELECT 1 FROM payment_reviews v WHERE v.order_id=o.id AND v.status='pending')) LIMIT 1`, [accountId])).rows.length > 0;
    }
}
export class PgAppleUnit implements AppleUnit {
    constructor(private readonly db: Database, private readonly billing: string, private readonly rest: ScopeFactory) { billingSchema(billing); }
    private scope(connection: Connection): AppleScope { return { payments: new PgPaymentRepository(connection, this.billing), apple: new PgAppleRepository(connection), ...this.rest(connection) }; }
    async transaction<T>(runner: (scope: AppleScope) => Promise<T>, options?: { signal?: AbortSignal }) {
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
