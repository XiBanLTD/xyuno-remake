import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { PgSocialRepository } from '../data/repositories/product-social.js';
import { SocialService } from '../business/product/social.js';
import type { SocialRepository, SocialScope, SocialUnitOfWork, SocialAccount } from '../business/ports/product-social.js';
import { socialInput, type SocialRequest } from '../api/product/social-controller.js';
import { socialRule } from '../api/product/social-errors.js';
import { legacyAsync } from '../api/failures.js';
import type { LegacyProductCore } from './product-core.js';
type Connection = Database | PoolClient;
interface SocialHost {
    db: Database;
    core: LegacyProductCore;
}
function repository(connection: Connection): SocialRepository {
    const source = new PgSocialRepository(connection);
    return {
        users: (...args) => socialRule(() => source.users(...args)),
        relations: (...args) => socialRule(() => source.relations(...args)),
        lockPair: (...args) => socialRule(() => source.lockPair(...args)),
        removeNonBlockRelations: (...args) => socialRule(() => source.removeNonBlockRelations(...args)),
        findRelation: (...args) => socialRule(() => source.findRelation(...args)),
        insertRelation: (...args) => socialRule(() => source.insertRelation(...args)),
        lockRelation: (...args) => socialRule(() => source.lockRelation(...args)),
        deleteRelation: (...args) => socialRule(() => source.deleteRelation(...args)),
        lockFriendRequest: (...args) => socialRule(() => source.lockFriendRequest(...args)),
        acceptFriendRequest: (...args) => socialRule(() => source.acceptFriendRequest(...args)),
        posts: (...args) => socialRule(() => source.posts(...args)),
        insertPost: (...args) => socialRule(() => source.insertPost(...args)),
        lockPost: (...args) => socialRule(() => source.lockPost(...args)),
        deletePost: (...args) => socialRule(() => source.deletePost(...args)),
        comments: (...args) => socialRule(() => source.comments(...args)),
        insertComment: (...args) => socialRule(() => source.insertComment(...args)),
        lockPublication: (...args) => socialRule(() => source.lockPublication(...args)),
        addLike: (...args) => socialRule(() => source.addLike(...args)),
        removeLike: (...args) => socialRule(() => source.removeLike(...args)),
        removePendingLike: (...args) => socialRule(() => source.removePendingLike(...args)),
        appendLikeBatch: (...args) => socialRule(() => source.appendLikeBatch(...args)),
        publicationStats: (...args) => socialRule(() => source.publicationStats(...args)),
        likeCount: (...args) => socialRule(() => source.likeCount(...args)),
        dueLikeBatches: (...args) => socialRule(() => source.dueLikeBatches(...args)),
        deleteLikeBatch: (...args) => socialRule(() => source.deleteLikeBatch(...args)),
        lockComment: (...args) => socialRule(() => source.lockComment(...args)),
        deleteComment: (...args) => socialRule(() => source.deleteComment(...args)),
        friends: (...args) => socialRule(() => source.friends(...args)),
        memberThread: (...args) => socialRule(() => source.memberThread(...args)),
        threads: (...args) => socialRule(() => source.threads(...args)),
        lockDirectThread: (...args) => socialRule(() => source.lockDirectThread(...args)),
        directThread: (...args) => socialRule(() => source.directThread(...args)),
        insertThread: (...args) => socialRule(() => source.insertThread(...args)),
        insertMember: (...args) => socialRule(() => source.insertMember(...args)),
        renameThread: (...args) => socialRule(() => source.renameThread(...args)),
        members: (...args) => socialRule(() => source.members(...args)),
        messages: (...args) => socialRule(() => source.messages(...args)),
        memberAccounts: (...args) => socialRule(() => source.memberAccounts(...args)),
        insertMessage: (...args) => socialRule(() => source.insertMessage(...args)),
        advanceThreadSequence: (...args) => socialRule(() => source.advanceThreadSequence(...args)),
        markSenderRead: (...args) => socialRule(() => source.markSenderRead(...args)),
        markThreadRead: (...args) => socialRule(() => source.markThreadRead(...args)),
        deactivateMember: (...args) => socialRule(() => source.deactivateMember(...args)),
        restoreMember: (...args) => socialRule(() => source.restoreMember(...args)),
        memberCount: (...args) => socialRule(() => source.memberCount(...args)),
        inboxUnread: (...args) => socialRule(() => source.inboxUnread(...args)),
        events: (...args) => socialRule(() => source.events(...args)),
        receipt: (...args) => socialRule(() => source.receipt(...args)),
        eventUnread: (...args) => socialRule(() => source.eventUnread(...args)),
        maxEvent: (...args) => socialRule(() => source.maxEvent(...args)),
        markEventsRead: (...args) => socialRule(() => source.markEventsRead(...args)),
    };
}
function scope(host: SocialHost, connection: Connection): SocialScope {
    return { social: repository(connection), core: {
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
    commentDelete(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).commentDelete(scope(this, connection), socialInput(request))); },
    threads(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).threads(scope(this, connection), socialInput(request))); },
    threadDetail(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).threadDetail(scope(this, connection), socialInput(request))); },
    threadMessages(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).threadMessages(scope(this, connection), socialInput(request))); },
    threadRead(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).threadRead(scope(this, connection), socialInput(request))); },
    threadMembers(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).threadMembers(scope(this, connection), socialInput(request))); },
    inbox(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).inbox(scope(this, connection), socialInput(request))); },
    socialEvents(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).socialEvents(scope(this, connection), socialInput(request))); },
    eventRead(this: SocialHost, connection: Connection, request: SocialRequest) { return legacyAsync(() => service(this).eventRead(scope(this, connection), socialInput(request))); },
    comments(this: SocialHost, connection: Connection, request: SocialRequest, targetType: string, targetId: string) { return legacyAsync(() => service(this).comments(scope(this, connection), socialInput(request), targetType, targetId)); },
    like(this: SocialHost, connection: Connection, request: SocialRequest, targetType: string, targetId: string) { return legacyAsync(() => service(this).like(scope(this, connection), socialInput(request), targetType, targetId)); },
    flushLikeNotifications(this: SocialHost, connection?: Connection | null, recipient: string | null = null, actor: string | null = null) { return legacyAsync(() => service(this).flushLikeNotifications(connection ? scope(this, connection) : null, recipient, actor)); },
    friendContact(this: SocialHost, connection: Connection, accountId: string, targetId: unknown) { return legacyAsync(() => service(this).friendContact(scope(this, connection), accountId, targetId)); },
    thread(this: SocialHost, connection: Connection, account: SocialAccount, id: string, lock = false) { return legacyAsync(() => service(this).thread(scope(this, connection), account, id, lock)); },
};
