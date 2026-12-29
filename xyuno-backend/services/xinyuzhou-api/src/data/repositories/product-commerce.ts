// Bind unvalidated legacy inputs and pre-serialized JSON without a column encoder.
// Keep undefined as PostgreSQL NULL; typed values below are validated primitives only.
import * as tables from '../schema/tables.js';
import { withOrm, rowsResult } from '../orm.js';
import { asc, desc, getTableColumns } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import type { CommerceRepository, Catalog, Order, Earning, Entitlement, Checkin, Cdk, Withdrawal, InvitePolicy, Invitation, InviteOutstanding, CommerceAccount, Activity, Participation, Empty } from '../../business/ports/product-commerce.js';
const statement = (source: string, values: readonly unknown[]): SQL => sql.join(source.split(/(\$\d+)/g).map(part => /^\$\d+$/.test(part) ? sql `${sql.param(values[Number(part.slice(1)) - 1])}` : sql.raw(part)), sql.raw(''));
export class PgCommerceRepository implements CommerceRepository {
    constructor(private readonly connection: Database | PoolClient) { }
    private query<T>(run: (orm: NodePgDatabase) => Promise<T>): Promise<T> { return withOrm(this.connection, run); }
    private async run<T extends Record<string, unknown>>(query: SQL) {
        if (this.connection instanceof Database) {
            const client = await this.connection.connect();
            try {
                return pgResult(await drizzle({ client }).execute<T>(query));
            }
            catch (error) {
                throw databaseError(error, 'query');
            }
            finally {
                client.release();
            }
        }
        return pgResult(await drizzle({ client: this.connection }).execute<T>(query));
    }
    catalog(values: [
        p1: string | undefined,
        p2: string,
        p3: number
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productCatalog).where(sql`${tables.productCatalog.enabled}=true AND ${tables.productCatalog.tenant_id} IN (${sql.param(values[0])},'*') AND ${tables.productCatalog.id}>${sql.param(values[1])}`).orderBy(asc(tables.productCatalog.id)).limit(values[2]))); }
    orders(values: [
        p1: string,
        p2: string,
        p3: number
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productOrders).where(sql`${tables.productOrders.account_id}=${sql.param(values[0])} AND ${tables.productOrders.id}>${sql.param(values[1])}`).orderBy(asc(tables.productOrders.id)).limit(values[2]))); }
    async availableProduct(values: [
        p1: unknown,
        p2: string | undefined
    ]) { return (await this.query(async orm => rowsResult(await orm.select().from(tables.productCatalog).where(sql`${tables.productCatalog.id}=${sql.param(values[0])} AND ${tables.productCatalog.enabled}=true AND ${tables.productCatalog.tenant_id} IN (${sql.param(values[1])},'*')`).for("share")))).rows[0]; }
    insertOrder(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: string
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.productOrders).values({ id: values[0], account_id: values[1], product_id: values[2], snapshot: sql`${sql.param(values[3])}` }).returning())); }
    async paymentOrder(values: [
        p1: string,
        p2: string
    ]) { return (await this.query(async orm => rowsResult(await orm.select().from(tables.productOrders).where(sql`${tables.productOrders.id}=${sql.param(values[0])} AND ${tables.productOrders.account_id}=${sql.param(values[1])}`).for("update")))).rows[0]; }
    async activeBeneficiary(values: [
        p1: string
    ]) {
        return (await this.query(async orm => rowsResult(await orm.select({ id: tables.accounts.id }).from(tables.accounts).where(sql`${tables.accounts.id}=${sql.param(values[0])} AND ${tables.accounts.product_status}='active'`).for("share")))).rows[0];
    }
    ownedDecoration(values: [
        p1: string,
        p2: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ "?column?": sql<number>`1` }).from(tables.productEntitlements).where(sql`${tables.productEntitlements.account_id}=${sql.param(values[0])} AND ${tables.productEntitlements.product_id}=${sql.param(values[1])} AND ${tables.productEntitlements.revoked}=false`))); }
    extendMembership(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: string,
        p5: string,
        p6: number
    ]) {
        return this.run<Empty>(statement(`INSERT INTO product_entitlements(id,account_id,order_id,kind,product_id,config,starts_at,expires_at)
          SELECT $1,$2,$3,'membership',$4,$5,GREATEST(now(),COALESCE(max(expires_at),now())),GREATEST(now(),COALESCE(max(expires_at),now()))+($6::integer*interval '1 day')
          FROM product_entitlements WHERE account_id=$2 AND kind='membership' AND revoked=false`, values));
    }
    grantDecoration(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: string,
        p5: string
    ]) { return this.query(async orm => orm.insert(tables.productEntitlements).values({ id: values[0], account_id: values[1], order_id: values[2], kind: sql`'decoration'`, product_id: values[3], config: sql`${sql.param(values[4])}` }).execute()); }
    insertEarning(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: number
    ]) {
        return this.query(async orm => orm.insert(tables.productEarnings).values({ id: values[0], account_id: values[1], order_id: values[2], amount: sql`${sql.param(values[3])}`, available_at: sql`now()+interval '7 days'` }).execute());
    }
    markPaid(values: [
        p1: string
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.productOrders).set({ status: sql`'paid'`, paid_at: sql`now()` }).where(sql`${tables.productOrders.id}=${sql.param(values[0])}`).returning())); }
    async refundOrder(values: [
        p1: string,
        p2: string
    ]) { return (await this.query(async orm => rowsResult(await orm.select().from(tables.productOrders).where(sql`${tables.productOrders.id}=${sql.param(values[0])} AND ${tables.productOrders.account_id}=${sql.param(values[1])}`).for("update")))).rows[0]; }
    orderEarning(values: [
        p1: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productEarnings).where(sql`${tables.productEarnings.order_id}=${sql.param(values[0])}`).for("update"))); }
    revokeEntitlements(values: [
        p1: string,
        p2: string
    ]) { return this.query(async orm => orm.update(tables.productEntitlements).set({ revoked: sql`true`, equipped: sql`false` }).where(sql`${tables.productEntitlements.order_id}=${sql.param(values[0])} AND ${tables.productEntitlements.account_id}=${sql.param(values[1])}`).execute()); }
    cancelEarnings(values: [
        p1: string
    ]) { return this.query(async orm => orm.update(tables.productEarnings).set({ status: sql`'cancelled'` }).where(sql`${tables.productEarnings.order_id}=${sql.param(values[0])} AND ${tables.productEarnings.status}='pending'`).execute()); }
    markRefunded(values: [
        p1: string
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.productOrders).set({ status: sql`'refunded'`, refunded_at: sql`now()` }).where(sql`${tables.productOrders.id}=${sql.param(values[0])}`).returning())); }
    memberships(values: [
        p1: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productEntitlements).where(sql`${tables.productEntitlements.account_id}=${sql.param(values[0])} AND ${tables.productEntitlements.kind}='membership' AND ${tables.productEntitlements.revoked}=false AND ${tables.productEntitlements.expires_at}>now()`).orderBy(asc(tables.productEntitlements.starts_at), asc(tables.productEntitlements.id)))); }
    checkins(values: [
        p1: string,
        p2: number
    ]) { return this.query(async orm => rowsResult(await orm.select({ day: tables.productCheckins.day, amount: tables.productCheckins.amount }).from(tables.productCheckins).where(sql`${tables.productCheckins.account_id}=${sql.param(values[0])}`).orderBy(desc(tables.productCheckins.day)).limit(values[1]))); }
    currentDay(values: [
    ]) {
        return this.run<{
            day: string;
        }>(statement("SELECT to_char(now() AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') AS day", values));
    }
    findCheckin(values: [
        p1: string,
        p2: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ day: tables.productCheckins.day, amount: tables.productCheckins.amount }).from(tables.productCheckins).where(sql`${tables.productCheckins.account_id}=${sql.param(values[0])} AND ${tables.productCheckins.day}=${sql.param(values[1])}`))); }
    insertCheckin(values: [
        p1: string,
        p2: string,
        p3: number
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.productCheckins).values({ account_id: values[0], day: sql`${sql.param(values[1])}`, amount: sql`${sql.param(values[2])}` }).returning({ day: tables.productCheckins.day, amount: tables.productCheckins.amount }))); }
    async lockCdk(values: [
        p1: string,
        p2: string | undefined
    ]) { return (await this.query(async orm => rowsResult(await orm.select().from(tables.productCdk).where(sql`${tables.productCdk.code_hash}=${sql.param(values[0])} AND ${tables.productCdk.tenant_id} IN (${sql.param(values[1])},'*')`).for("update")))).rows[0]; }
    cdkClaim(values: [
        p1: string,
        p2: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ "?column?": sql<number>`1` }).from(tables.productCdkClaims).where(sql`${tables.productCdkClaims.code_id}=${sql.param(values[0])} AND ${tables.productCdkClaims.account_id}=${sql.param(values[1])}`))); }
    insertCdkClaim(values: [
        p1: string,
        p2: string
    ]) { return this.query(async orm => orm.insert(tables.productCdkClaims).values({ code_id: values[0], account_id: values[1] }).execute()); }
    incrementCdk(values: [
        p1: string
    ]) { return this.query(async orm => orm.update(tables.productCdk).set({ uses: sql`${tables.productCdk.uses}+1` }).where(sql`${tables.productCdk.id}=${sql.param(values[0])}`).execute()); }
    inventory(values: [
        p1: string,
        p2: string,
        p3: number
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productEntitlements).where(sql`${tables.productEntitlements.account_id}=${sql.param(values[0])} AND ${tables.productEntitlements.kind}='decoration' AND ${tables.productEntitlements.revoked}=false AND ${tables.productEntitlements.id}>${sql.param(values[1])}`).orderBy(asc(tables.productEntitlements.id)).limit(values[2]))); }
    async lockDecoration(values: [
        p1: string,
        p2: string
    ]) { return (await this.query(async orm => rowsResult(await orm.select().from(tables.productEntitlements).where(sql`${tables.productEntitlements.id}=${sql.param(values[0])} AND ${tables.productEntitlements.account_id}=${sql.param(values[1])} AND ${tables.productEntitlements.kind}='decoration' AND ${tables.productEntitlements.revoked}=false`).for("update")))).rows[0]; }
    unequipSlot(values: [
        p1: string,
        p2: unknown
    ]) { return this.query(async orm => orm.update(tables.productEntitlements).set({ equipped: sql`false` }).where(sql`${tables.productEntitlements.account_id}=${sql.param(values[0])} AND ${tables.productEntitlements.kind}='decoration' AND COALESCE(${tables.productEntitlements.config}->>'slot','theme')=${sql.param(values[1])}`).execute()); }
    equip(values: [
        p1: string,
        p2: unknown
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.productEntitlements).set({ equipped: sql`${sql.param(values[1])}` }).where(sql`${tables.productEntitlements.id}=${sql.param(values[0])}`).returning())); }
    withdrawals(values: [
        p1: string,
        p2: string,
        p3: number
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productWithdrawals).where(sql`${tables.productWithdrawals.account_id}=${sql.param(values[0])} AND ${tables.productWithdrawals.id}>${sql.param(values[1])}`).orderBy(asc(tables.productWithdrawals.id)).limit(values[2]))); }
    insertWithdrawal(values: [
        p1: string,
        p2: string,
        p3: unknown
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.productWithdrawals).values({ id: values[0], account_id: values[1], amount: sql`${sql.param(values[2])}` }).returning())); }
    earningTotals(values: [
        p1: string
    ]) {
        return this.run<{
            pending: string;
            settled: string;
            withdrawn: string;
        }>(statement(`SELECT
      COALESCE((SELECT sum(amount) FROM product_earnings WHERE account_id=$1 AND status='pending'),0) AS pending,
      COALESCE((SELECT sum(amount) FROM product_earnings WHERE account_id=$1 AND status='settled'),0) AS settled,
      COALESCE((SELECT sum(amount) FROM product_withdrawals WHERE account_id=$1 AND status IN ('pending','completed')),0) AS withdrawn`, values));
    }
    earnings(values: [
        p1: string,
        p2: string,
        p3: number
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productEarnings).where(sql`${tables.productEarnings.account_id}=${sql.param(values[0])} AND ${tables.productEarnings.id}>${sql.param(values[1])}`).orderBy(asc(tables.productEarnings.id)).limit(values[2]))); }
    invitePolicy(values: [
        p1: string | undefined
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ tenant_id: tables.productInvitePolicies.tenant_id, bind_reward: tables.productInvitePolicies.bind_reward, conversation_reward: tables.productInvitePolicies.conversation_reward, enabled: tables.productInvitePolicies.enabled, revision: tables.productInvitePolicies.revision }).from(tables.productInvitePolicies).where(sql`${tables.productInvitePolicies.tenant_id} IN (${sql.param(values[0])},'*')`).orderBy(sql`(${tables.productInvitePolicies.tenant_id}=${sql.param(values[0])}) DESC`).limit(1)));
    }
    inviter(values: [
        p1: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ inviter_id: tables.productInvites.inviter_id, bound_at: tables.productInvites.bound_at }).from(tables.productInvites).where(sql`${tables.productInvites.account_id}=${sql.param(values[0])}`))); }
    inviteCount(values: [
        p1: string
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ n: sql<number>`count(*)::integer`.as("n") }).from(tables.productInvites).where(sql`${tables.productInvites.inviter_id}=${sql.param(values[0])}`)));
    }
    invitees(values: [
        p1: string,
        p2: string,
        p3: number
    ]) {
        return this.run<Invitation & { id: string }>(statement(`SELECT i.account_id AS id,i.account_id,a.display->>'name' AS name,i.bound_at,
      i.reward_snapshot,i.conversation_claimed_at,EXISTS(
        SELECT 1 FROM messages m JOIN conversations v ON v.id=m.conversation_id
        JOIN generation_jobs j ON j.account_id=v.account_id AND j.conversation_id=v.id AND j.request_id=m.request_id
        WHERE v.account_id=i.account_id AND m.role='assistant' AND m.active=true AND j.kind='turn' AND j.status='completed' AND j.created_at>=i.bound_at
      ) AS conversation_completed FROM product_invites i JOIN accounts a ON a.id=i.account_id
      WHERE i.inviter_id=$1 AND i.account_id>$2 ORDER BY i.account_id LIMIT $3`, values));
    }
    async findInviter(values: [
        p1: string
    ]) { return (await this.query(async orm => rowsResult(await orm.select({ id: tables.accounts.id, tenant_id: tables.accounts.tenant_id, upstream_user_id: tables.accounts.upstream_user_id }).from(tables.accounts).where(sql`substr(md5(${tables.accounts.id}),1,12)=${sql.param(values[0])} AND ${tables.accounts.product_status}='active'`).for("share")))).rows[0]; }
    lockInviteGraph(values: [
        p1: string
    ]) { return this.run<Empty>(statement('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', values)); }
    lockInvitation(values: [
        p1: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productInvites).where(sql`${tables.productInvites.account_id}=${sql.param(values[0])}`).for("update"))); }
    inviteCycle(values: [
        p1: string,
        p2: string
    ]) {
        return this.run<Empty>(statement(`WITH RECURSIVE ancestors AS (
      SELECT account_id,inviter_id,ARRAY[account_id] AS visited FROM product_invites WHERE account_id=$1
      UNION ALL SELECT p.account_id,p.inviter_id,a.visited||p.account_id FROM product_invites p JOIN ancestors a ON p.account_id=a.inviter_id WHERE NOT p.account_id=ANY(a.visited)
    ) SELECT 1 FROM ancestors WHERE inviter_id=$2`, values));
    }
    bindInvitation(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: string
    ]) {
        return this.query(async orm => orm.insert(tables.productInvites).values({ account_id: values[0], code: values[1], inviter_id: values[2], bound_at: sql`now()`, reward_snapshot: sql`${sql.param(values[3])}` }).onConflictDoUpdate({ target: [tables.productInvites.account_id], set: { inviter_id: values[2], bound_at: sql`now()`, reward_snapshot: sql`${sql.param(values[3])}` } }).execute());
    }
    async lockInviteReward(values: [
        p1: string,
        p2: string
    ]) { return (await this.query(async orm => rowsResult(await orm.select().from(tables.productInvites).where(sql`${tables.productInvites.account_id}=${sql.param(values[0])} AND ${tables.productInvites.inviter_id}=${sql.param(values[1])}`).for("update")))).rows[0]; }
    completedInviteTurn(values: [
        p1: string,
        p2: Date | null
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ "?column?": sql<number>`1` }).from(alias(tables.messages,"m")).innerJoin(alias(tables.conversations,"v"), sql`${alias(tables.conversations,"v").id}=${alias(tables.messages,"m").conversation_id}`).innerJoin(alias(tables.generationJobs,"j"), sql`${alias(tables.generationJobs,"j").account_id}=${alias(tables.conversations,"v").account_id} AND ${alias(tables.generationJobs,"j").conversation_id}=${alias(tables.conversations,"v").id} AND ${alias(tables.generationJobs,"j").request_id}=${alias(tables.messages,"m").request_id}`).innerJoin(alias(tables.accounts,"a"), sql`${alias(tables.accounts,"a").id}=${alias(tables.conversations,"v").account_id}`).where(sql`${alias(tables.conversations,"v").account_id}=${sql.param(values[0])} AND ${alias(tables.accounts,"a").product_status}='active'
      AND ${alias(tables.messages,"m").role}='assistant' AND ${alias(tables.messages,"m").active}=true AND ${alias(tables.generationJobs,"j").kind}='turn' AND ${alias(tables.generationJobs,"j").status}='completed' AND ${alias(tables.generationJobs,"j").created_at}>=${sql.param(values[1])}`).limit(1)));
    }
    markInviteReward(values: [
        p1: string
    ]) { return this.query(async orm => orm.update(tables.productInvites).set({ conversation_claimed_at: sql`now()` }).where(sql`${tables.productInvites.account_id}=${sql.param(values[0])}`).execute()); }
    inviteOutstanding(values: [
        accountId: string,
        tenantId: string
    ]) {
        return this.run<InviteOutstanding>(statement(`WITH invited AS (
      SELECT i.account_id AS id,i.bound_at,i.reward_snapshot,
        CASE WHEN a.product_status='active' AND i.conversation_claimed_at IS NULL AND (i.reward_snapshot->>'conversation_reward')::bigint>0 THEN EXISTS(
          SELECT 1 FROM messages m JOIN conversations v ON v.id=m.conversation_id
          JOIN generation_jobs j ON j.account_id=v.account_id AND j.conversation_id=v.id AND j.request_id=m.request_id
          WHERE v.account_id=i.account_id AND m.role='assistant' AND m.active=true AND j.kind='turn' AND j.status='completed' AND j.created_at>=i.bound_at
        ) ELSE false END AS eligible
      FROM product_invites i JOIN accounts a ON a.id=i.account_id WHERE i.inviter_id=$1 AND a.tenant_id=$2
    ), amounts AS (
      SELECT id,bound_at,'bind' AS stage,(reward_snapshot->>'bind_reward')::bigint AS due FROM invited WHERE reward_snapshot->>'delivery'='claim_timed'
      UNION ALL SELECT id,bound_at,'conversation',(reward_snapshot->>'conversation_reward')::bigint FROM invited WHERE eligible
      UNION ALL SELECT i.account_id,i.bound_at,'registration',(i.reward_snapshot->>'invitee_reward')::bigint
        FROM product_invites i JOIN accounts a ON a.id=i.inviter_id AND a.tenant_id=$2 WHERE i.account_id=$1 AND i.reward_snapshot->>'delivery'='claim_timed'
    ), paid AS (
      SELECT invited AS id,stage,sum(amount) AS received FROM product_invite_payouts WHERE beneficiary=$1 GROUP BY invited,stage
    ) SELECT id,bound_at,stage,(due-coalesce(received,0))::text AS remaining FROM amounts LEFT JOIN paid USING(id,stage)
      WHERE due>coalesce(received,0) ORDER BY bound_at,id,stage`, values));
    }
    insertInvitePayouts(values: [
        beneficiary: string,
        operationId: string,
        parts: string
    ]) {
        return this.run<Empty>(statement(`INSERT INTO product_invite_payouts(beneficiary,invited,stage,operation_id,amount)
      SELECT $1,invited,stage,$2,amount FROM jsonb_to_recordset($3::jsonb) AS p(invited text,stage text,amount bigint)`, values));
    }
    markInvitesClaimed(values: [
        inviterId: string,
        invited: string[]
    ]) {
        return this.run<Empty>(statement('UPDATE product_invites SET conversation_claimed_at=now() WHERE inviter_id=$1 AND account_id=ANY($2::text[])', values));
    }
    activities(values: [
        p1: string,
        p2: string | undefined,
        p3: string,
        p4: number
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ ...getTableColumns(alias(tables.productActivities,"a")), participation_id: sql`${alias(tables.productParticipations,"p").id}`.as("participation_id"), primary_claimed: alias(tables.productParticipations,"p").primary_claimed, secondary_claimed: alias(tables.productParticipations,"p").secondary_claimed, review_status: alias(tables.productParticipations,"p").review_status, review_reason: alias(tables.productParticipations,"p").review_reason }).from(alias(tables.productActivities,"a")).leftJoin(alias(tables.productParticipations,"p"), sql`${alias(tables.productParticipations,"p").activity_id}=${alias(tables.productActivities,"a").id} AND ${alias(tables.productParticipations,"p").account_id}=${sql.param(values[0])}`).where(sql`${alias(tables.productActivities,"a").tenant_id} IN (${sql.param(values[1])},'*') AND ${alias(tables.productActivities,"a").enabled}=true AND ${alias(tables.productActivities,"a").starts_at}<=now() AND (${alias(tables.productActivities,"a").ends_at} IS NULL OR ${alias(tables.productActivities,"a").ends_at}>now()) AND ${alias(tables.productActivities,"a").id}>${sql.param(values[2])}`).orderBy(sql`${alias(tables.productActivities,"a").id}`).limit(values[3])));
    }
    async availableActivity(values: [
        p1: string,
        p2: string | undefined
    ]) {
        return (await this.query(async orm => rowsResult(await orm.select().from(tables.productActivities).where(sql`${tables.productActivities.id}=${sql.param(values[0])} AND ${tables.productActivities.tenant_id} IN (${sql.param(values[1])},'*') AND ${tables.productActivities.enabled}=true
      AND ${tables.productActivities.starts_at}<=now() AND (${tables.productActivities.ends_at} IS NULL OR ${tables.productActivities.ends_at}>now())`).for("share")))).rows[0];
    }
    joinActivity(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: unknown
    ]) {
        return this.query(async orm => rowsResult(await orm.insert(tables.productParticipations).values({ id: values[0], activity_id: values[1], account_id: values[2], evidence: sql`${sql.param(values[3])}` }).onConflictDoUpdate({ target: [tables.productParticipations.activity_id,tables.productParticipations.account_id], set: { account_id: sql`EXCLUDED.account_id` } }).returning()));
    }
    async lockParticipation(values: [
        p1: string,
        p2: string
    ]) { return (await this.query(async orm => rowsResult(await orm.select().from(tables.productParticipations).where(sql`${tables.productParticipations.activity_id}=${sql.param(values[0])} AND ${tables.productParticipations.account_id}=${sql.param(values[1])}`).for("update")))).rows[0]; }
    completedActivityTurn(values: [
        p1: string,
        p2: Date
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ "?column?": sql<number>`1` }).from(alias(tables.messages,"m")).innerJoin(alias(tables.conversations,"v"), sql`${alias(tables.conversations,"v").id}=${alias(tables.messages,"m").conversation_id}`).innerJoin(alias(tables.generationJobs,"j"), sql`${alias(tables.generationJobs,"j").account_id}=${alias(tables.conversations,"v").account_id} AND ${alias(tables.generationJobs,"j").conversation_id}=${alias(tables.conversations,"v").id} AND ${alias(tables.generationJobs,"j").request_id}=${alias(tables.messages,"m").request_id}`).where(sql`${alias(tables.conversations,"v").account_id}=${sql.param(values[0])} AND ${alias(tables.messages,"m").role}='assistant' AND ${alias(tables.messages,"m").active}=true AND ${alias(tables.generationJobs,"j").kind}='turn' AND ${alias(tables.generationJobs,"j").status}='completed' AND ${alias(tables.generationJobs,"j").created_at}>=${sql.param(values[1])}`).limit(1)));
    }
    markActivityReward(values: [
        p1: string
    ], column: 'primary_claimed' | 'secondary_claimed') { return this.query(async orm=>rowsResult(await orm.update(tables.productParticipations).set(column==='primary_claimed'?{primary_claimed:true}:{secondary_claimed:true}).where(sql`${tables.productParticipations.id}=${sql.param(values[0])}`).returning())); }
    async adminProduct(values: [
        p1: string,
        p2: string | null
    ]) { return (await this.query(async orm => rowsResult(await orm.select().from(tables.productCatalog).where(sql`${tables.productCatalog.id}=${sql.param(values[0])} AND (${sql.param(values[1])}::text IS NULL OR ${tables.productCatalog.tenant_id}=${sql.param(values[1])})`).for("update")))).rows[0]; }
    async approvedCreator(values: [
        p1: unknown,
        p2: string | null
    ]) {
        return (await this.query(async orm => rowsResult(await orm.select({ id: alias(tables.accounts,"a").id }).from(alias(tables.accounts,"a")).innerJoin(alias(tables.productCreators,"x"), sql`${alias(tables.productCreators,"x").account_id}=${alias(tables.accounts,"a").id}`).where(sql`${alias(tables.accounts,"a").id}=${sql.param(values[0])} AND ${alias(tables.productCreators,"x").status}='approved' AND ${alias(tables.accounts,"a").product_status}='active' AND (${sql.param(values[1])}::text IS NULL OR ${alias(tables.accounts,"a").tenant_id}=${sql.param(values[1])})`)))).rows[0];
    }
    updateProduct(values: [
        p1: string,
        p2: string,
        p3: number,
        p4: string,
        p5: boolean,
        p6: unknown,
        p7: number
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.productCatalog).set({ name: values[1], price: sql`${sql.param(values[2])}`, config: sql`${sql.param(values[3])}`, enabled: values[4], beneficiary_id: sql`${sql.param(values[5])}`, share_bps: values[6] }).where(sql`${tables.productCatalog.id}=${sql.param(values[0])}`).returning())); }
    insertProduct(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: string,
        p5: number,
        p6: string,
        p7: boolean,
        p8: unknown,
        p9: number
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.productCatalog).values({ id: values[0], tenant_id: values[1], name: values[2], kind: values[3], price: sql`${sql.param(values[4])}`, config: sql`${sql.param(values[5])}`, enabled: values[6], beneficiary_id: sql`${sql.param(values[7])}`, share_bps: values[8] }).returning())); }
    async adminActivity(values: [
        p1: string,
        p2: string | null
    ]) { return (await this.query(async orm => rowsResult(await orm.select().from(tables.productActivities).where(sql`${tables.productActivities.id}=${sql.param(values[0])} AND (${sql.param(values[1])}::text IS NULL OR ${tables.productActivities.tenant_id}=${sql.param(values[1])})`).for("update")))).rows[0]; }
    participants(values: [
        p1: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ "?column?": sql<number>`1` }).from(tables.productParticipations).where(sql`${tables.productParticipations.activity_id}=${sql.param(values[0])}`).limit(1))); }
    updateActivity(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: number,
        p5: number,
        p6: boolean,
        p7: Date,
        p8: Date | null
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.productActivities).set({ title: values[1], description: values[2], primary_reward: sql`${sql.param(values[3])}`, secondary_reward: sql`${sql.param(values[4])}`, enabled: values[5], starts_at: sql`${sql.param(values[6])}`, ends_at: sql`${sql.param(values[7])}` }).where(sql`${tables.productActivities.id}=${sql.param(values[0])}`).returning())); }
    insertActivity(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: string,
        p5: number,
        p6: number,
        p7: boolean,
        p8: Date,
        p9: Date | null
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.productActivities).values({ id: values[0], tenant_id: values[1], title: values[2], description: values[3], primary_reward: sql`${sql.param(values[4])}`, secondary_reward: sql`${sql.param(values[5])}`, enabled: values[6], starts_at: sql`${sql.param(values[7])}`, ends_at: sql`${sql.param(values[8])}` }).returning())); }
}
