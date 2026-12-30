import type { ProductQuery } from './product-query.js';
import type { WorkCommentsRepository } from './work-comments.js';
export type Empty = Record<string, unknown>;
export interface SocialAccount {
    id: string;
    tenant_id?: string;
    display?: {
        name?: string;
    };
}
export interface SocialContext {
    account: SocialAccount;
    operation: 'read' | 'write' | 'update';
    /** The HTTP method; a like and its removal share a route and differ only here. */
    method?: string;
    body: unknown;
    query?: ProductQuery;
    params: string[];
}
export interface User extends Record<string, unknown> {
    id: string;
    name: string | null;
    avatar: string | null;
    bio: string | null;
}
export interface Relation extends Record<string, unknown> {
    id: string;
    account_id: string;
    target_id: string;
    kind: string;
    status: string;
}
export interface Post extends Record<string, unknown> {
    id: string;
    account_id: string;
    text: string;
    publication_id: string | null;
    visibility: string;
    status: string;
}
export interface Comment extends Record<string, unknown> {
    id: string;
    account_id: string;
    target_type: string;
    target_id: string;
    text: string;
    mentions: string[];
    status: string;
}
export interface LikeBatch extends Record<string, unknown> {
    account_id: string;
    target_id: string;
    recipient_id: string;
    like_count: number;
    payload: Record<string, unknown>;
    due_at: Date;
}
export interface Thread extends Record<string, unknown> {
    id: string;
    owner_id: string;
    kind: string;
    title: string;
    next_seq: number;
    direct_key: string | null;
    through_seq?: number;
}
export interface ThreadMessage extends Record<string, unknown> {
    id: string;
    thread_id: string;
    account_id: string;
    seq: number;
    text: string;
    created_at: Date;
}
export interface SocialEvent extends Record<string, unknown> {
    seq: string;
    kind: string;
    resource_id: string;
    payload: unknown;
    created_at: Date;
    /** Under a category receipt or marked read one by one. */
    read_at?: boolean;
}
export interface SocialCore {
    account(id: unknown): Promise<unknown>;
    allowContact(first: string, second: unknown): Promise<unknown>;
    event(accountId: unknown, kind: unknown, resourceId: string, payload: unknown): Promise<unknown>;
    publication(account: SocialAccount, id: unknown): Promise<unknown>;
    target(account: SocialAccount, type: string, id: string): Promise<{
        account_id: string;
        name?: unknown;
        kind?: unknown;
    }>;
    blocked(first: string, second: string): Promise<boolean>;
    enforce(account: SocialAccount, options: {
        kind: string;
    }): Promise<unknown>;
}
export interface SocialScope {
    social: SocialRepository;
    /** Comments on a published work: replies, likes, visibility (batch 4). */
    workComments: WorkCommentsRepository;
    core: SocialCore;
}
export interface SocialUnitOfWork {
    transaction<T>(run: (scope: SocialScope) => Promise<T>): Promise<T>;
}
export interface SocialRepository {
    users(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: number
    ]): Promise<{
        rows: User[];
    }>;
    relations(values: [
        p1: string,
        p2: string,
        p3: number
    ]): Promise<{
        rows: Relation[];
    }>;
    lockPair(values: [
        p1: string
    ]): Promise<{
        rows: Empty[];
    }>;
    removeNonBlockRelations(values: [
        p1: string,
        p2: unknown
    ]): Promise<{
        rows: Empty[];
    }>;
    findRelation(values: [
        p1: string,
        p2: unknown,
        p3: unknown
    ]): Promise<{
        rows: Relation[];
    }>;
    insertRelation(values: [
        p1: string,
        p2: string,
        p3: unknown,
        p4: unknown,
        p5: string
    ]): Promise<{
        rows: Relation[];
    }>;
    lockRelation(values: [
        p1: string,
        p2: string
    ]): Promise<Relation | undefined>;
    deleteRelation(values: [
        p1: string
    ]): Promise<{
        rows: Empty[];
    }>;
    lockFriendRequest(values: [
        p1: string,
        p2: string
    ]): Promise<Relation | undefined>;
    acceptFriendRequest(values: [
        p1: string
    ]): Promise<{
        rows: Empty[];
    }>;
    posts(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: boolean,
        p5: number
    ]): Promise<{
        rows: Post[];
    }>;
    insertPost(values: [
        p1: string,
        p2: string,
        p3: unknown,
        p4: unknown,
        p5: unknown
    ]): Promise<{
        rows: Post[];
    }>;
    lockPost(values: [
        p1: string,
        p2: string
    ]): Promise<Post | undefined>;
    deletePost(values: [
        p1: string
    ]): Promise<{
        rows: Empty[];
    }>;
    comments(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: string,
        p5: number
    ]): Promise<{
        rows: Comment[];
    }>;
    insertComment(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: string,
        p5: unknown,
        p6: string
    ]): Promise<{
        rows: Comment[];
    }>;
    lockPublication(values: [
        p1: string
    ]): Promise<{
        rows: {
            id: string;
        }[];
    }>;
    addLike(values: [
        p1: string,
        p2: string,
        p3: string
    ], targetType: string): Promise<{
        rows: {
            account_id: string;
            like_count: number;
        }[];
    }>;
    removeLike(values: [
        p1: string,
        p2: string,
        p3: string
    ]): Promise<{
        rows: {
            account_id: string;
            like_count?: number;
        }[];
    }>;
    removePendingLike(values: [
        p1: string,
        p2: string
    ]): Promise<{
        rows: Empty[];
    }>;
    appendLikeBatch(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: string
    ]): Promise<{
        rows: Empty[];
    }>;
    publicationStats(values: [
        p1: string
    ]): Promise<{
        rows: {
            likes: number;
            read_count: number;
            heat_seed: number;
        }[];
    }>;
    likeCount(values: [
        p1: string,
        p2: string
    ]): Promise<{
        rows: {
            n: number;
        }[];
    }>;
    dueLikeBatches(values: [
        p1: string | null,
        p2: string | null
    ]): Promise<{
        rows: LikeBatch[];
    }>;
    deleteLikeBatch(values: [
        p1: string,
        p2: string
    ]): Promise<{
        rows: Empty[];
    }>;
    lockComment(values: [
        p1: string,
        p2: string
    ]): Promise<Comment | undefined>;
    deleteComment(values: [
        p1: string
    ]): Promise<{
        rows: Empty[];
    }>;
    friends(values: [
        p1: string,
        p2: unknown
    ]): Promise<{
        rows: Empty[];
    }>;
    memberThread(values: [
        p1: string,
        p2: string
    ], lock: boolean): Promise<Thread | undefined>;
    threads(values: [
        p1: string,
        p2: string,
        p3: number
    ]): Promise<{
        rows: Thread[];
    }>;
    lockDirectThread(values: [
        p1: string
    ]): Promise<{
        rows: Empty[];
    }>;
    directThread(values: [
        p1: string
    ]): Promise<{
        rows: Thread[];
    }>;
    insertThread(values: [
        p1: string,
        p2: string,
        p3: unknown,
        p4: string | null,
        p5: string
    ]): Promise<{
        rows: Thread[];
    }>;
    insertMember(values: [
        p1: string,
        p2: unknown
    ]): Promise<{
        rows: Empty[];
    }>;
    renameThread(values: [
        p1: string,
        p2: string
    ]): Promise<{
        rows: Thread[];
    }>;
    members(values: [
        p1: string
    ]): Promise<{
        rows: {
            account_id: string;
            joined_at: Date;
            name: string | null;
            avatar: string | null;
        }[];
    }>;
    messages(values: [
        p1: string,
        p2: number | null,
        p3: string,
        p4: number,
        p5: number | null
    ], forward: boolean): Promise<{
        rows: ThreadMessage[];
    }>;
    memberAccounts(values: [
        p1: string
    ]): Promise<{
        rows: {
            account_id: string;
        }[];
    }>;
    insertMessage(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: number,
        p5: unknown
    ]): Promise<{
        rows: ThreadMessage[];
    }>;
    advanceThreadSequence(values: [
        p1: string
    ]): Promise<{
        rows: Empty[];
    }>;
    markSenderRead(values: [
        p1: string,
        p2: string,
        p3: number
    ]): Promise<{
        rows: Empty[];
    }>;
    markThreadRead(values: [
        p1: string,
        p2: string,
        p3: unknown
    ]): Promise<{
        rows: {
            through_seq: number;
        }[];
    }>;
    deactivateMember(values: [
        p1: string,
        p2: unknown
    ]): Promise<{
        rows: Empty[];
    }>;
    restoreMember(values: [
        p1: string,
        p2: unknown,
        p3: number
    ]): Promise<{
        rows: Empty[];
    }>;
    memberCount(values: [
        p1: string
    ]): Promise<{
        rows: {
            n: number;
        }[];
    }>;
    inboxUnread(values: [
        p1: string
    ]): Promise<{
        rows: {
            category: string;
            unread_count: number;
            event_cursor: string;
        }[];
    }>;
    events(values: [
        p1: string,
        p2: number | null,
        p3: number,
        p4: string,
        p5: number | null
    ], forward: boolean): Promise<{
        rows: SocialEvent[];
    }>;
    receipt(values: [
        p1: string,
        p2: string
    ]): Promise<{
        rows: {
            through_seq: string;
        }[];
    }>;
    eventUnread(values: [
        p1: string,
        p2: string,
        p3: string
    ]): Promise<{
        rows: {
            n: number;
        }[];
    }>;
    maxEvent(values: [
        p1: string,
        p2: string
    ]): Promise<{
        rows: {
            seq: string;
        }[];
    }>;
    markEventsRead(values: [
        p1: string,
        p2: unknown,
        p3: string
    ]): Promise<{
        rows: {
            through_seq: string;
            category: string;
        }[];
    }>;
    /** Marks the account's own events of the category read one by one; returns the rows it newly wrote. */
    markItemsRead(values: [
        p1: string,
        p2: number[],
        p3: string
    ]): Promise<{
        rows: {
            seq: string;
        }[];
    }>;
}
