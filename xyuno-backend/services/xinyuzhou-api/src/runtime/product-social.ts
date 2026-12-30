import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { PgSocialRepository } from '../data/repositories/product-social.js';
import { PgWorkCommentsRepository } from '../data/repositories/work-comments.js';
import { SocialService } from '../business/product/social.js';
import type { SocialRepository, SocialScope, SocialUnitOfWork, SocialAccount } from '../business/ports/product-social.js';
import { socialInput, type SocialRequest } from '../api/product/social-controller.js';
import { socialRule } from '../api/product/social-errors.js';
import { legacyAsync } from '../api/failures.js';
import type { LegacyProductCore } from './product-core.js';
import { mapRepository } from './map-repository.js';
type Connection = Database | PoolClient;
interface SocialHost {
    db: Database;
    core: LegacyProductCore;
}
const socialKeys: Record<keyof SocialRepository, true> = {
    users: true,
    relations: true,
    lockPair: true,
    removeNonBlockRelations: true,
    findRelation: true,
    insertRelation: true,
    lockRelation: true,
    deleteRelation: true,
    lockFriendRequest: true,
    acceptFriendRequest: true,
    posts: true,
    insertPost: true,
    lockPost: true,
    deletePost: true,
    comments: true,
    insertComment: true,
    lockPublication: true,
    addLike: true,
    removeLike: true,
    removePendingLike: true,
    appendLikeBatch: true,
    publicationStats: true,
    likeCount: true,
    dueLikeBatches: true,
    deleteLikeBatch: true,
    lockComment: true,
    deleteComment: true,
    friends: true,
    memberThread: true,
    threads: true,
    lockDirectThread: true,
    directThread: true,
    insertThread: true,
    insertMember: true,
    renameThread: true,
    members: true,
    messages: true,
    memberAccounts: true,
    insertMessage: true,
    advanceThreadSequence: true,
    markSenderRead: true,
    markThreadRead: true,
    deactivateMember: true,
    restoreMember: true,
    memberCount: true,
    inboxUnread: true,
    events: true,
    receipt: true,
    eventUnread: true,
    maxEvent: true,
    markEventsRead: true,
    markItemsRead: true,
};
function repository(connection: Connection): SocialRepository {
    return mapRepository<SocialRepository>(new PgSocialRepository(connection), socialKeys, socialRule);
}
function scope(host: SocialHost, connection: Connection): SocialScope {
    return { social: repository(connection), workComments: new PgWorkCommentsRepository(connection), core: {
            account: id => socialRule(() => host.core.account(connection, id)),
            allowContact: (first, second) => socialRule(() => host.core.allowContact(connection, first, second as string)),
            event: (accountId, kind, resourceId, payload) => socialRule(() => host.core.event(connection, accountId as string, kind as string, resourceId, payload)),
            publication: (account, id) => socialRule(() => host.core.publication(connection, account, id)),
            target: (account, type, id) => socialRule(() => host.core.target(connection, account, type, id)),
            blocked: (first, second) => socialRule(() => host.core.blocked(connection, first, second)),
            enforce: (account, options) => socialRule(() => host.core.enforce(account, { ...options, client: connection })),
        } };
}
function service(host: SocialHost) { const unit: SocialUnitOfWork = { transaction: run => socialRule(() => host.db.transaction(connection => run(scope(host, connection)))) }; return new SocialService(unit); }
export const socialMethods = {
    socialUsers(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).socialUsers(scope(this, connection), socialInput(request))); },
    relations(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).relations(scope(this, connection), socialInput(request))); },
    relationDelete(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).relationDelete(scope(this, connection), socialInput(request))); },
    friendAccept(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).friendAccept(scope(this, connection), socialInput(request))); },
    posts(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).posts(scope(this, connection), socialInput(request))); },
    postDelete(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).postDelete(scope(this, connection), socialInput(request))); },
    postComments(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).postComments(scope(this, connection), socialInput(request))); },
    postLike(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).postLike(scope(this, connection), socialInput(request))); },
    workCommentDelete(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).workCommentDelete(scope(this, connection), socialInput(request))); },
    workCommentLike(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).workCommentLike(scope(this, connection), socialInput(request))); },
    commentDelete(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).commentDelete(scope(this, connection), socialInput(request))); },
    threads(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).threads(scope(this, connection), socialInput(request))); },
    threadDetail(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).threadDetail(scope(this, connection), socialInput(request))); },
    threadMessages(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).threadMessages(scope(this, connection), socialInput(request))); },
    threadRead(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).threadRead(scope(this, connection), socialInput(request))); },
    threadMembers(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).threadMembers(scope(this, connection), socialInput(request))); },
    inbox(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).inbox(scope(this, connection), socialInput(request))); },
    socialEvents(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).socialEvents(scope(this, connection), socialInput(request))); },
    readItems(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).readItems(scope(this, connection), socialInput(request))); },
    eventRead(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).eventRead(scope(this, connection), socialInput(request))); },
    comments(this: SocialHost, connection: Connection, request: SocialRequest, targetType: string, targetId: string) { return legacyAsync(() => service(this).comments(scope(this, connection), socialInput(request), targetType, targetId)); },
    like(this: SocialHost, connection: Connection, request: SocialRequest, targetType: string, targetId: string) { return legacyAsync(() => service(this).like(scope(this, connection), socialInput(request), targetType, targetId)); },
    flushLikeNotifications(this: SocialHost, connection?: Connection | null, recipient: string | null = null, actor: string | null = null) { return legacyAsync(() => service(this).flushLikeNotifications(connection ? scope(this, connection) : null, recipient, actor)); },
    friendContact(this: SocialHost, connection: Connection, accountId: string, targetId: unknown) { return legacyAsync(() => service(this).friendContact(scope(this, connection), accountId, targetId)); },
    thread(this: SocialHost, connection: Connection, account: SocialAccount, id: string, lock = false) { return legacyAsync(() => service(this).thread(scope(this, connection), account, id, lock)); },
};
