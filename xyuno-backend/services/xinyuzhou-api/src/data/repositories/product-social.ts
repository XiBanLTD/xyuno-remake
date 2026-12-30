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
import type { SocialRepository, User, Relation, Post, Comment, LikeBatch, Thread, ThreadMessage, SocialEvent, Empty } from '../../business/ports/product-social.js';
const statement = (source: string, values: readonly unknown[]): SQL => sql.join(source.split(/(\$\d+)/g).map(part => /^\$\d+$/.test(part) ? sql `${sql.param(values[Number(part.slice(1)) - 1])}` : sql.raw(part)), sql.raw(''));
// The categories of the notification pages. An event of a kind not listed anywhere falls under `system`.
const eventCategory = (parameter: string) => `(${parameter}='all' OR (${parameter}='likes' AND kind IN ('like','collection','comment_like'))
  OR (${parameter}='like' AND kind IN ('like','comment_like'))
  OR (${parameter}='collection' AND kind='collection')
  OR (${parameter}='collection_follow' AND kind IN ('collection','follow'))
  OR (${parameter}='follows' AND kind IN ('follow','friend_request','friend_accepted'))
  OR (${parameter}='comments' AND kind IN ('comment','mention'))
  OR (${parameter}='system' AND kind NOT IN ('like','collection','comment_like','follow','friend_request','friend_accepted','comment','mention','message')))`;
// Read means: under a receipt of the event's category, or marked one by one.
const eventRead = (account: string, event: string) => `(EXISTS(SELECT 1 FROM product_event_reads i WHERE i.account_id=${account} AND i.seq=${event})
  OR EXISTS(SELECT 1 FROM product_event_receipts r WHERE r.account_id=${account} AND r.through_seq>=${event} AND ${eventCategory('r.category')}))`;
export class PgSocialRepository implements SocialRepository {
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
    users(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: number
    ]) {
        return this.run<User>(statement(`SELECT a.id,a.display->>'name' AS name,a.display->>'avatar' AS avatar,a.display->>'bio' AS bio
      FROM accounts a WHERE a.product_status='active' AND a.id<>$1 AND a.id>$2
      AND ($3='' OR a.id=$3 OR a.display->>'name' ILIKE '%' || $3 || '%')
      AND NOT EXISTS(SELECT 1 FROM product_relations r WHERE r.kind='block' AND ((r.account_id=$1 AND r.target_id=a.id) OR (r.target_id=$1 AND r.account_id=a.id)))
      ORDER BY a.id LIMIT $4`, values));
    }
    relations(values: [
        p1: string,
        p2: string,
        p3: number
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ ...getTableColumns(alias(tables.productRelations,"r")), target_name: sql<string | null>`${alias(tables.accounts,"a").display}->>'name'`.as("target_name"), target_avatar: sql<string | null>`${alias(tables.accounts,"a").display}->>'avatar'`.as("target_avatar"), requester_name: sql<string | null>`${alias(tables.accounts,"b").display}->>'name'`.as("requester_name") }).from(alias(tables.productRelations,"r")).innerJoin(alias(tables.accounts,"a"), sql`${alias(tables.accounts,"a").id}=${alias(tables.productRelations,"r").target_id}`).innerJoin(alias(tables.accounts,"b"), sql`${alias(tables.accounts,"b").id}=${alias(tables.productRelations,"r").account_id}`).where(sql`(${alias(tables.productRelations,"r").account_id}=${sql.param(values[0])} OR (${alias(tables.productRelations,"r").target_id}=${sql.param(values[0])} AND ${alias(tables.productRelations,"r").kind}='friend_request')) AND ${alias(tables.productRelations,"r").id}>${sql.param(values[1])}`).orderBy(sql`${alias(tables.productRelations,"r").id}`).limit(values[2])));
    }
    lockPair(values: [
        p1: string
    ]) { return this.run<Empty>(statement('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', values)); }
    removeNonBlockRelations(values: [
        p1: string,
        p2: unknown
    ]) {
        return this.query(async orm => orm.delete(tables.productRelations).where(sql`${tables.productRelations.kind}<>'block' AND
      ((${tables.productRelations.account_id}=${sql.param(values[0])} AND ${tables.productRelations.target_id}=${sql.param(values[1])}) OR (${tables.productRelations.account_id}=${sql.param(values[1])} AND ${tables.productRelations.target_id}=${sql.param(values[0])}))`).execute());
    }
    findRelation(values: [
        p1: string,
        p2: unknown,
        p3: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productRelations).where(sql`${tables.productRelations.account_id}=${sql.param(values[0])} AND ${tables.productRelations.target_id}=${sql.param(values[1])} AND ${tables.productRelations.kind}=${sql.param(values[2])}`))); }
    insertRelation(values: [
        p1: string,
        p2: string,
        p3: unknown,
        p4: unknown,
        p5: string
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.productRelations).values({ id: values[0], account_id: values[1], target_id: sql`${sql.param(values[2])}`, kind: sql`${sql.param(values[3])}`, status: values[4] }).returning())); }
    async lockRelation(values: [
        p1: string,
        p2: string
    ]) { return (await this.query(async orm => rowsResult(await orm.select().from(tables.productRelations).where(sql`${tables.productRelations.id}=${sql.param(values[0])} AND (${tables.productRelations.account_id}=${sql.param(values[1])} OR (${tables.productRelations.target_id}=${sql.param(values[1])} AND ${tables.productRelations.kind}='friend_request'))`).for("update")))).rows[0]; }
    deleteRelation(values: [
        p1: string
    ]) { return this.query(async orm => orm.delete(tables.productRelations).where(sql`${tables.productRelations.id}=${sql.param(values[0])}`).execute()); }
    async lockFriendRequest(values: [
        p1: string,
        p2: string
    ]) { return (await this.query(async orm => rowsResult(await orm.select().from(tables.productRelations).where(sql`${tables.productRelations.id}=${sql.param(values[0])} AND ${tables.productRelations.target_id}=${sql.param(values[1])} AND ${tables.productRelations.kind}='friend_request'`).for("update")))).rows[0]; }
    acceptFriendRequest(values: [
        p1: string
    ]) { return this.query(async orm => orm.update(tables.productRelations).set({ status: sql`'accepted'` }).where(sql`${tables.productRelations.id}=${sql.param(values[0])}`).execute()); }
    posts(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: boolean,
        p5: number
    ]) {
        return this.run<Post>(statement(`SELECT p.*,a.display->>'name' AS author_name,a.display->>'avatar' AS author_avatar,
        (SELECT count(*)::integer FROM product_likes l WHERE l.target_type='post' AND l.target_id=p.id) AS like_count,
        (SELECT count(*)::integer FROM product_comments x WHERE x.target_type='post' AND x.target_id=p.id AND x.status='active') AS comment_count,
        EXISTS(SELECT 1 FROM product_likes l WHERE l.account_id=$1 AND l.target_type='post' AND l.target_id=p.id) AS liked
        FROM product_posts p JOIN accounts a ON a.id=p.account_id WHERE p.status='active' AND a.product_status='active' AND p.id>$2
        AND (p.visibility='public' OR p.account_id=$1 OR EXISTS(SELECT 1 FROM product_relations f WHERE f.kind='friend_request' AND f.status='accepted'
          AND ((f.account_id=$1 AND f.target_id=p.account_id) OR (f.target_id=$1 AND f.account_id=p.account_id))))
        AND ($3='' OR p.account_id=$3) AND ($4::boolean=false OR p.account_id=$1 OR EXISTS(SELECT 1 FROM product_relations f WHERE f.account_id=$1 AND f.target_id=p.account_id AND f.kind='follow'))
        AND NOT EXISTS(SELECT 1 FROM product_relations b WHERE b.kind='block' AND ((b.account_id=$1 AND b.target_id=p.account_id) OR (b.target_id=$1 AND b.account_id=p.account_id)))
        ORDER BY p.id LIMIT $5`, values));
    }
    insertPost(values: [
        p1: string,
        p2: string,
        p3: unknown,
        p4: unknown,
        p5: unknown
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.productPosts).values({ id: values[0], account_id: values[1], text: sql`${sql.param(values[2])}`, publication_id: sql`${sql.param(values[3])}`, visibility: sql`${sql.param(values[4])}` }).returning())); }
    async lockPost(values: [
        p1: string,
        p2: string
    ]) { return (await this.query(async orm => rowsResult(await orm.select().from(tables.productPosts).where(sql`${tables.productPosts.id}=${sql.param(values[0])} AND ${tables.productPosts.account_id}=${sql.param(values[1])}`).for("update")))).rows[0]; }
    deletePost(values: [
        p1: string
    ]) { return this.query(async orm => orm.update(tables.productPosts).set({ status: sql`'deleted'` }).where(sql`${tables.productPosts.id}=${sql.param(values[0])}`).execute()); }
    comments(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: string,
        p5: number
    ]) {
        return this.run<Comment>(statement(`SELECT x.*,a.display->>'name' AS author_name FROM product_comments x JOIN accounts a ON a.id=x.account_id
        WHERE x.target_type=$1 AND x.target_id=$2 AND x.status='active' AND x.id>$3 AND a.product_status='active'
        AND NOT EXISTS(SELECT 1 FROM product_relations b WHERE b.kind='block' AND ((b.account_id=$4 AND b.target_id=x.account_id) OR (b.target_id=$4 AND b.account_id=x.account_id)))
        ORDER BY x.id LIMIT $5`, values));
    }
    insertComment(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: string,
        p5: unknown,
        p6: string
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.productComments).values({ id: values[0], account_id: values[1], target_type: values[2], target_id: values[3], text: sql`${sql.param(values[4])}`, mentions: sql`${sql.param(values[5])}` }).returning())); }
    lockPublication(values: [
        p1: string
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ id: tables.sharedWorks.id }).from(tables.sharedWorks).where(sql`${tables.sharedWorks.id}=${sql.param(values[0])}`).for("share")));
    }
    addLike(values: [
        p1: string,
        p2: string,
        p3: string
    ], targetType: string) {
        return (targetType === 'publication' ? this.query(async orm => rowsResult(await orm.insert(tables.productLikes).values({ account_id: values[0], target_type: values[1], target_id: values[2] }).onConflictDoUpdate({ target: [tables.productLikes.account_id,tables.productLikes.target_type,tables.productLikes.target_id], set: { like_count: sql`product_likes.like_count+1` } }).returning({ account_id: tables.productLikes.account_id, like_count: tables.productLikes.like_count }))) : this.query(async orm => rowsResult(await orm.insert(tables.productLikes).values({ account_id: values[0], target_type: values[1], target_id: values[2] }).onConflictDoNothing().returning({ account_id: tables.productLikes.account_id, like_count: tables.productLikes.like_count }))));
    }
    removeLike(values: [
        p1: string,
        p2: string,
        p3: string
    ]) {
        return this.query(async orm => rowsResult(await orm.delete(tables.productLikes).where(sql`${tables.productLikes.account_id}=${sql.param(values[0])} AND ${tables.productLikes.target_type}=${sql.param(values[1])} AND ${tables.productLikes.target_id}=${sql.param(values[2])}`).returning({ account_id: tables.productLikes.account_id })));
    }
    removePendingLike(values: [
        p1: string,
        p2: string
    ]) { return this.query(async orm => orm.delete(tables.productLikeNotifications).where(sql`${tables.productLikeNotifications.account_id}=${sql.param(values[0])} AND ${tables.productLikeNotifications.target_id}=${sql.param(values[1])}`).execute()); }
    appendLikeBatch(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: string
    ]) {
        return this.query(async orm => orm.insert(tables.productLikeNotifications).values({ account_id: values[0], target_id: values[1], recipient_id: values[2], like_count: sql`1`, payload: sql`${sql.param(values[3])}` }).onConflictDoUpdate({ target: [tables.productLikeNotifications.account_id,tables.productLikeNotifications.target_id], set: { like_count: sql`product_like_notifications.like_count+1`, payload: sql`EXCLUDED.payload` } }).execute());
    }
    publicationStats(values: [
        p1: string
    ]) {
        return this.run<{
            likes: number;
            read_count: number;
            heat_seed: number;
        }>(statement(`SELECT
             COALESCE((SELECT sum(l.like_count)
               FROM product_likes l
               WHERE l.target_type='publication' AND l.target_id=$1),0)::integer AS likes,
             COALESCE(read_count,0)::integer AS read_count,
             COALESCE(heat_seed,500)::integer AS heat_seed
           FROM shared_works
           WHERE id=$1`, values));
    }
    likeCount(values: [
        p1: string,
        p2: string
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ n: sql<number>`COALESCE(sum(${tables.productLikes.like_count}),0)::integer`.as("n") }).from(tables.productLikes).where(sql`${tables.productLikes.target_type}=${sql.param(values[0])} AND ${tables.productLikes.target_id}=${sql.param(values[1])}`)));
    }
    dueLikeBatches(values: [
        p1: string | null,
        p2: string | null
    ]) {
        return this.run<LikeBatch>(statement(`SELECT * FROM product_like_notifications WHERE due_at<=now()
      AND ($1::text IS NULL OR recipient_id=$1) AND ($2::text IS NULL OR account_id=$2)
      ORDER BY due_at,account_id,target_id LIMIT 100 FOR UPDATE SKIP LOCKED`, values));
    }
    deleteLikeBatch(values: [
        p1: string,
        p2: string
    ]) { return this.query(async orm => orm.delete(tables.productLikeNotifications).where(sql`${tables.productLikeNotifications.account_id}=${sql.param(values[0])} AND ${tables.productLikeNotifications.target_id}=${sql.param(values[1])}`).execute()); }
    async lockComment(values: [
        p1: string,
        p2: string
    ]) { return (await this.query(async orm => rowsResult(await orm.select().from(tables.productComments).where(sql`${tables.productComments.id}=${sql.param(values[0])} AND ${tables.productComments.account_id}=${sql.param(values[1])}`).for("update")))).rows[0]; }
    deleteComment(values: [
        p1: string
    ]) { return this.query(async orm => orm.update(tables.productComments).set({ status: sql`'deleted'` }).where(sql`${tables.productComments.id}=${sql.param(values[0])}`).execute()); }
    friends(values: [
        p1: string,
        p2: unknown
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ "?column?": sql<number>`1` }).from(tables.productRelations).where(sql`${tables.productRelations.kind}='friend_request' AND ${tables.productRelations.status}='accepted'
      AND ((${tables.productRelations.account_id}=${sql.param(values[0])} AND ${tables.productRelations.target_id}=${sql.param(values[1])}) OR (${tables.productRelations.account_id}=${sql.param(values[1])} AND ${tables.productRelations.target_id}=${sql.param(values[0])}))`)));
    }
    async memberThread(values: [
        p1: string,
        p2: string
    ], lock: boolean) {
        return (await this.run<Thread>(statement(`SELECT t.*,m.through_seq FROM product_threads t JOIN product_thread_members m ON m.thread_id=t.id
      WHERE t.id=$1 AND m.account_id=$2 AND m.active=true${lock ? ' FOR UPDATE OF t' : ''}`, values))).rows[0];
    }
    threads(values: [
        p1: string,
        p2: string,
        p3: number
    ]) {
        return this.run<Thread>(statement(`SELECT t.*,m.through_seq,
        CASE WHEN t.kind='direct' THEN COALESCE((SELECT NULLIF(a.display->>'name','') FROM product_thread_members peer
          JOIN accounts a ON a.id=peer.account_id WHERE peer.thread_id=t.id AND peer.account_id<>$1 AND a.product_status='active' LIMIT 1),'已注销用户')
          ELSE t.title END AS display_name,
        latest.text AS last_message,latest.created_at AS last_message_at,
        (SELECT count(*)::integer FROM product_thread_messages x WHERE x.thread_id=t.id AND x.seq>m.through_seq AND x.account_id<>$1
          AND NOT EXISTS(SELECT 1 FROM product_relations b WHERE b.kind='block' AND
            ((b.account_id=$1 AND b.target_id=x.account_id) OR (b.target_id=$1 AND b.account_id=x.account_id)))) AS unread_count
        FROM product_threads t JOIN product_thread_members m ON m.thread_id=t.id
        LEFT JOIN LATERAL (SELECT x.text,x.created_at FROM product_thread_messages x WHERE x.thread_id=t.id
          AND NOT EXISTS(SELECT 1 FROM product_relations b WHERE b.kind='block' AND
            ((b.account_id=$1 AND b.target_id=x.account_id) OR (b.target_id=$1 AND b.account_id=x.account_id))) ORDER BY x.seq DESC LIMIT 1) latest ON true
        WHERE m.account_id=$1 AND m.active=true AND t.id>$2 ORDER BY t.id LIMIT $3`, values));
    }
    lockDirectThread(values: [
        p1: string
    ]) { return this.run<Empty>(statement('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', values)); }
    directThread(values: [
        p1: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productThreads).where(sql`${tables.productThreads.direct_key}=${sql.param(values[0])}`))); }
    insertThread(values: [
        p1: string,
        p2: string,
        p3: unknown,
        p4: string | null,
        p5: string
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.productThreads).values({ id: values[0], owner_id: values[1], kind: sql`${sql.param(values[2])}`, direct_key: values[3], title: values[4] }).returning())); }
    insertMember(values: [
        p1: string,
        p2: unknown
    ]) { return this.query(async orm => orm.insert(tables.productThreadMembers).values({ thread_id: values[0], account_id: sql`${sql.param(values[1])}` }).execute()); }
    renameThread(values: [
        p1: string,
        p2: string
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.productThreads).set({ title: values[1] }).where(sql`${tables.productThreads.id}=${sql.param(values[0])}`).returning())); }
    members(values: [
        p1: string
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ account_id: alias(tables.productThreadMembers,"m").account_id, joined_at: alias(tables.productThreadMembers,"m").joined_at, name: sql<string | null>`${alias(tables.accounts,"a").display}->>'name'`.as("name"), avatar: sql<string | null>`${alias(tables.accounts,"a").display}->>'avatar'`.as("avatar") }).from(alias(tables.productThreadMembers,"m")).innerJoin(alias(tables.accounts,"a"), sql`${alias(tables.accounts,"a").id}=${alias(tables.productThreadMembers,"m").account_id}`).where(sql`${alias(tables.productThreadMembers,"m").thread_id}=${sql.param(values[0])} AND ${alias(tables.productThreadMembers,"m").active}=true`).orderBy(sql`${alias(tables.productThreadMembers,"m").account_id}`)));
    }
    messages(values: [
        p1: string,
        p2: number | null,
        p3: string,
        p4: number,
        p5: number | null
    ], forward: boolean) {
        return this.run<ThreadMessage>(statement(`SELECT x.*,a.display->>'name' AS author_name FROM product_thread_messages x JOIN accounts a ON a.id=x.account_id
        WHERE x.thread_id=$1 AND ($2::integer IS NULL OR x.seq>$2) AND ($5::integer IS NULL OR x.seq<$5) AND NOT EXISTS(SELECT 1 FROM product_relations b WHERE b.kind='block'
          AND ((b.account_id=$3 AND b.target_id=x.account_id) OR (b.target_id=$3 AND b.account_id=x.account_id)))
        ORDER BY x.seq ${forward ? 'ASC' : 'DESC'} LIMIT $4`, values));
    }
    memberAccounts(values: [
        p1: string
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ account_id: tables.productThreadMembers.account_id }).from(tables.productThreadMembers).where(sql`${tables.productThreadMembers.thread_id}=${sql.param(values[0])} AND ${tables.productThreadMembers.active}=true`).orderBy(asc(tables.productThreadMembers.account_id))));
    }
    insertMessage(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: number,
        p5: unknown
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.productThreadMessages).values({ id: values[0], thread_id: values[1], account_id: values[2], seq: values[3], text: sql`${sql.param(values[4])}` }).returning())); }
    advanceThreadSequence(values: [
        p1: string
    ]) { return this.query(async orm => orm.update(tables.productThreads).set({ next_seq: sql`${tables.productThreads.next_seq}+1` }).where(sql`${tables.productThreads.id}=${sql.param(values[0])}`).execute()); }
    markSenderRead(values: [
        p1: string,
        p2: string,
        p3: number
    ]) { return this.query(async orm => orm.update(tables.productThreadMembers).set({ through_seq: values[2] }).where(sql`${tables.productThreadMembers.thread_id}=${sql.param(values[0])} AND ${tables.productThreadMembers.account_id}=${sql.param(values[1])}`).execute()); }
    markThreadRead(values: [
        p1: string,
        p2: string,
        p3: unknown
    ]) {
        return this.query(async orm => rowsResult(await orm.update(tables.productThreadMembers).set({ through_seq: sql`GREATEST(${tables.productThreadMembers.through_seq},${sql.param(values[2])})` }).where(sql`${tables.productThreadMembers.thread_id}=${sql.param(values[0])} AND ${tables.productThreadMembers.account_id}=${sql.param(values[1])}`).returning({ through_seq: tables.productThreadMembers.through_seq })));
    }
    deactivateMember(values: [
        p1: string,
        p2: unknown
    ]) { return this.query(async orm => orm.update(tables.productThreadMembers).set({ active: sql`false` }).where(sql`${tables.productThreadMembers.thread_id}=${sql.param(values[0])} AND ${tables.productThreadMembers.account_id}=${sql.param(values[1])}`).execute()); }
    restoreMember(values: [
        p1: string,
        p2: unknown,
        p3: number
    ]) {
        return this.query(async orm => orm.insert(tables.productThreadMembers).values({ thread_id: values[0], account_id: sql`${sql.param(values[1])}`, through_seq: values[2] }).onConflictDoUpdate({ target: [tables.productThreadMembers.thread_id,tables.productThreadMembers.account_id], set: { active: sql`true`, through_seq: values[2] } }).execute());
    }
    memberCount(values: [
        p1: string
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ n: sql<number>`count(*)::integer`.as("n") }).from(tables.productThreadMembers).where(sql`${tables.productThreadMembers.thread_id}=${sql.param(values[0])} AND ${tables.productThreadMembers.active}=true`)));
    }
    inboxUnread(values: [
        p1: string
    ]) {
        return this.run<{
            category: string;
            unread_count: number;
            event_cursor: string;
        }>(statement(`SELECT categories.category,count(e.seq)::integer AS unread_count,
        (SELECT COALESCE(max(seq),0)::text FROM product_events WHERE account_id=$1) AS event_cursor
      FROM (VALUES ('likes'),('like'),('collection'),('collection_follow'),('system'),('comments'),('follows')) categories(category)
      LEFT JOIN product_events e ON e.account_id=$1 AND ${eventCategory('categories.category')}
        AND NOT ${eventRead('$1', 'e.seq')}
      GROUP BY categories.category`, values));
    }
    events(values: [
        p1: string,
        p2: number | null,
        p3: number,
        p4: string,
        p5: number | null
    ], forward: boolean) {
        return this.run<SocialEvent>(statement(`SELECT seq,kind,resource_id,
        CASE WHEN kind='system_notice' THEN payload || COALESCE((SELECT jsonb_build_object('claimed_at',c.claimed_at) FROM notice_claims c WHERE c.event_seq=product_events.seq),'{}'::jsonb) ELSE payload END AS payload,
        created_at,${eventRead('$1', 'product_events.seq')} AS read_at
      FROM product_events WHERE account_id=$1 AND ($2::bigint IS NULL OR seq>$2) AND ($5::bigint IS NULL OR seq<$5) AND ${eventCategory('$4')}
      ORDER BY seq ${forward ? 'ASC' : 'DESC'} LIMIT $3`, values));
    }
    receipt(values: [
        p1: string,
        p2: string
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ through_seq: sql<string>`COALESCE(max(${tables.productEventReceipts.through_seq}),0)`.as("through_seq") }).from(tables.productEventReceipts).where(sql`${tables.productEventReceipts.account_id}=${sql.param(values[0])} AND ${tables.productEventReceipts.category} IN (${sql.param(values[1])},'all')`)));
    }
    eventUnread(values: [
        p1: string,
        p2: string,
        p3: string
    ]) {
        return this.run<{
            n: number;
        }>(statement(`SELECT count(*)::integer AS n FROM product_events WHERE account_id=$1 AND seq>$2
      AND ${eventCategory('$3')} AND NOT ${eventRead('$1', 'product_events.seq')}`, values));
    }
    maxEvent(values: [
        p1: string,
        p2: string
    ]) { return this.query(async orm=> { const t=tables.productEvents; return rowsResult(await orm.select({seq:sql<string>`COALESCE(max(${t.seq}),0)`}).from(t).where(sql`${t.account_id}=${sql.param(values[0])} AND ${statement(eventCategory('$2'),values)}`)); }); }
    markEventsRead(values: [
        p1: string,
        p2: unknown,
        p3: string
    ]) {
        return this.query(async orm => rowsResult(await orm.insert(tables.productEventReceipts).values({ account_id: values[0], through_seq: sql`${sql.param(values[1])}`, category: values[2] }).onConflictDoUpdate({ target: [tables.productEventReceipts.account_id,tables.productEventReceipts.category], set: { through_seq: sql`GREATEST(product_event_receipts.through_seq,${sql.param(values[1])})` } }).returning({ through_seq: tables.productEventReceipts.through_seq, category: tables.productEventReceipts.category })));
    }
    markItemsRead(values: [
        p1: string,
        p2: number[],
        p3: string
    ]) {
        return this.run<{
            seq: string;
        }>(statement(`INSERT INTO product_event_reads(account_id,seq)
      SELECT account_id,seq FROM product_events WHERE account_id=$1 AND seq=ANY($2::bigint[]) AND ${eventCategory('$3')}
      ON CONFLICT DO NOTHING RETURNING seq`, [values[0], `{${values[1].join(',')}}`, values[2]]));
    }
}
