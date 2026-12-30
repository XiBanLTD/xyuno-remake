import type { Snapshot, WorkContent } from './works.js';
import type { CommittedPinFailure, ProductAccount, EnforceOptions, ProductSafety } from './product-core.js';
export interface OperationRequest {
    account: ProductAccount;
    method: string;
    body: unknown;
    query: {
        get(name: string): string | null;
    };
    params: string[];
}
export interface PublicationInput {
    publication_id: unknown;
    work_id?: unknown;
    source_revision?: unknown;
    sourceRevision?: unknown;
    requested_visibility?: unknown;
    requestedVisibility?: unknown;
    snapshot: Snapshot;
}
export interface Creator extends Record<string, unknown> {
    id: string;
    account_id: string;
    status: string;
    statement: string;
}
export interface OperationPublication extends Record<string, unknown> {
    id: string;
    account_id: string;
    source_work_id: string | null;
    visibility: string;
    revision: number;
    kind: string;
    name: string;
    content: WorkContent;
}
export interface Review extends Record<string, unknown> {
    id: string;
    status: string;
    account_id: string;
    publication_id: string;
    snapshot: Snapshot;
    source_revision: number;
    requested_visibility: string;
}
export interface Report extends Record<string, unknown> {
    id: string;
    account_id: string;
    target_account_id: string;
    target_id: string;
    target_type: string;
    reason: string;
    status: string;
}
export interface Comment extends Record<string, unknown> {
    id: string;
    account_id: string;
    target_type: string;
    target_id: string;
}
export interface ThreadMessage extends Record<string, unknown> {
    id: string;
    account_id: string;
    thread_id: string;
}
export interface Ticket extends Record<string, unknown> {
    id: string;
    account_id: string;
    subject: string;
    status: string;
}
export interface TicketMessage extends Record<string, unknown> {
    id: string;
    ticket_id: string;
    author_id: string;
    author_role: string;
    text: string;
    attachments: string[];
}
export type PrivateResource = 'jobs' | 'conversations' | 'works' | 'personas' | 'profileFacts' | 'migrationSnapshots' | 'migrationImports' | 'legacyAssets' | 'likes' | 'safety' | 'events' | 'eventReceipts' | 'requestReplays';
export interface OperationsScope {
    repository: OperationsRepository;
    core: {
        event(accountId:string,kind:string,resourceId:string,payload:unknown):Promise<unknown>;
        enforce(account: ProductAccount, options: EnforceOptions): Promise<ProductSafety>;
        account(id: unknown): Promise<{
            id: string;
        }>;
        target(account: ProductAccount, type: string, id: unknown): Promise<{
            account_id: string;
        }>;
        verifyPin(account: ProductAccount, pin: unknown): Promise<CommittedPinFailure | null>;
    };
    thread(account: ProductAccount, id: string): Promise<unknown>;
    works?: {
        publish(account: ProductAccount, body: unknown): Promise<unknown>;
        assets?: {
            references(account: ProductAccount, kind: string, id: string, content: WorkContent, options: {
                publication?: boolean;
                additionalIds?: string[];
            }): Promise<unknown>;
            /** A short-lived URL for a stored object the caller has already been authorised to read. */
            sign?(objectKey: string): Promise<string>;
        };
    };
    billing?: {
        wallet(account: ProductAccount): Promise<{
            held?: number | string;
        }>;
    };
}
export interface OperationsRepository {
    creatorApplications(values: [
        accountId: string
    ]): Promise<{
        rows: Creator[];
    }>;
    lockCreator(values: [
        key: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    creatorForUpdate(values: [
        accountId: string
    ]): Promise<{
        rows: Creator[];
    }>;
    applyCreator(values: [
        id: string,
        accountId: string,
        statement: unknown
    ]): Promise<{
        rows: Creator[];
    }>;
    lockOwnedPublication(values: [
        id: unknown,
        accountId: string
    ]): Promise<{
        rows: OperationPublication[];
    }>;
    pendingReviews(values: [
        id: unknown
    ]): Promise<{
        rows: {
            id: string;
        }[];
    }>;
    cancelPreviousReview(values: [
        id: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    removeReviewReferences(values: [
        accountId: string,
        id: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    insertReview(values: [
        id: string,
        accountId: string,
        workId: unknown,
        publicationId: unknown,
        sourceRevision: unknown,
        snapshot: string | undefined,
        visibility: string
    ]): Promise<{
        rows: Review[];
    }>;
    markPendingPublication(values: [
        id: unknown
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    /** Whether the account is an approved creator: the player's studio shows the creator center, not the application, when it is. */
    creatorApproved(values: [accountId: string]): Promise<{ rows: { approved: boolean }[] }>;
    creatorReviewDirectory(values: [accountId: string, cursor: string, limit: number]): Promise<{ rows: ({ id: string } & Record<string, unknown>)[] }>;
    creatorReviews(values: [
        accountId: string,
        cursor: string,
        limit: number
    ]): Promise<{
        rows: Review[];
    }>;
    reports(values: [
        accountId: string,
        cursor: string,
        limit: number
    ]): Promise<{ rows: Pick<Report,'id'|'target_type'|'target_id'|'reason'|'status'|'resolution'|'created_at'>[] }>;
    findComment(values: [
        id: unknown
    ]): Promise<{
        rows: Comment[];
    }>;
    findMessage(values: [
        id: unknown
    ]): Promise<{
        rows: ThreadMessage[];
    }>;
    createReport(values: [
        id: string,
        accountId: string,
        type: string,
        targetId: unknown,
        targetAccountId: string,
        reason: unknown
    ]): Promise<{ rows: Pick<Report,'id'|'target_type'|'target_id'|'status'|'created_at'>[] }>;
    tickets(values: [
        accountId: string,
        cursor: string,
        limit: number
    ]): Promise<{
        rows: Ticket[];
    }>;
    archiveTicket(id:string, newRound?:boolean):Promise<void>;
    createTicket(values: [
        id: string,
        accountId: string,
        subject: unknown
    ]): Promise<{
        rows: Ticket[];
    }>;
    createTicketMessage(values: [
        id: string,
        ticketId: string,
        accountId: string,
        text: unknown,
        attachments: string | undefined,
        context?: string | undefined
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    lockOwnedTicket(values: [
        id: string,
        accountId: string
    ]): Promise<{
        rows: Ticket[];
    }>;
    ownedTicket(values: [
        id: string,
        accountId: string
    ]): Promise<{
        rows: Ticket[];
    }>;
    setTicketStatus(values: [
        id: string,
        status: unknown
    ]): Promise<{
        rows: Ticket[];
    }>;
    ticketMessagePage(values: [
        ticketId: string,
        cursor: string | null,
        limit: number
    ]): Promise<{
        rows: TicketMessage[];
    }>;
    ticketMessageExists(values: [
        ticketId: string,
        id: string
    ]): Promise<boolean>;
    createTicketReply(values: [
        id: string,
        ticketId: string,
        accountId: string,
        text: unknown,
        attachments: string | undefined,
        context?: string | undefined
    ]): Promise<{
        rows: TicketMessage[];
    }>;
    /** The ready asset a message of the account's own ticket names and holds a support reference to; nothing else qualifies. */
    messageAttachment(values: [
        accountId: string,
        ticketId: string,
        messageId: string,
        assetId: string
    ]): Promise<{
        rows: { id: string; object_key: string; width: number | null; height: number | null }[];
    }>;
    reopenTicket(values: [
        id: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    lockDeactivatingAccount(values: [
        accountId: string
    ]): Promise<{
        rows: {
            id: string;
        }[];
    }>;
    busyGenerations(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    pendingMoney(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    /** Real payments that may have been paid or wait on a person; they pause deactivation. */
    pendingPayments(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    /** Closes the payment rows of orders that were cancelled before anything was sent. */
    closeUnissuedPayments(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    providerLeases(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    deactivateAccount(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    withdrawAccountPublications(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    erasePosts(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    eraseComments(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    removeRelations(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    leaveThreads(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    ownedGroups(values: [
        accountId: string
    ]): Promise<{
        rows: {
            id: string;
        }[];
    }>;
    nextGroupOwner(values: [
        accountId: string
    ]): Promise<{
        rows: {
            account_id: string;
        }[];
    }>;
    transferGroup(values: [
        id: string,
        ownerId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    deactivateGroup(values: [
        id: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    removeCollections(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    removeAlbums(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    removeHistory(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    removeReadReceipts(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    removeLikeNotifications(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    /** Batch 4: the likes this account gave comments; the comments themselves are erased with the account's other content. */
    removeBadgeGrants(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    removeCommentLikes(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    cancelOrders(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    disableCatalog(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    cancelReviews(values: [
        accountId: string
    ]): Promise<{
        rows: {
            id: string;
        }[];
    }>;
    erasePrivateResource(values: [
        accountId: string
    ], resource: PrivateResource): Promise<{
        rows: Record<string, unknown>[];
    }>;
    removePrivateAssets(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    clearProviderResponses(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    recordDeactivation(values: [
        id: string,
        accountId: string,
        tenant: string | undefined,
        action: string,
        details: string | undefined
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
}
