import type {ModelSignalDetails} from '../inference/model-signals.js';
import type { ListSort } from './list-sort.js';
import type { Snapshot, WorkContent } from './works.js';
export interface AdminActor {
    id: string;
    role: string;
    tenant_id?: string | null;
    permissions?: unknown;
    capabilities?: unknown;
    access?: string;
}
export type AdminQuery = Readonly<Record<string, string | null>>;
export type AdminResult = Record<string, unknown>;
export interface AdminId extends Record<string, unknown> {
    id: string;
}
export type CdkStatus = 'active' | 'expired' | 'exhausted' | 'revoked';
export type CdkCursor = readonly [createdAt: string, id: string];
export interface AdminCdk extends AdminId {
    tenant_id: string;
    amount: string;
    max_uses: number;
    uses: number;
    expires_at: Date | null;
    enabled: boolean;
    created_at: string;
    created_by: string | null;
    batch_id: string | null;
    status: CdkStatus;
    revoked_at: Date | null;
    revoked_by: string | null;
}
export interface CdkClaim {
    account_id: string;
    amount: string;
    created_at: string;
}
export interface CdkListFilters {
    tenant: string | null;
    batch: string | null;
    status: CdkStatus | null;
    createdFrom: Date | null;
    createdTo: Date | null;
    expiresFrom: Date | null;
    expiresTo: Date | null;
    cursor: CdkCursor | null;
    limit: number;
}
export interface CdkCreate {
    id: string;
    tenant: string;
    hash: string;
    amount: number;
    maxUses: number;
    expires: Date | null;
    actor: string;
    batch: string | null;
}
export interface AdminBillingAccount extends AdminId {
    product_status: string;
    tenant_id: string;
    upstream_user_id: string | null;
    display: unknown;
}
export interface AdminAsset extends AdminId {
    object_key: string;
    width: number;
    height: number;
}
export interface AdminPublication extends AdminId {
    account_id: string;
    kind: string;
    name: string;
    content: WorkContent;
    visibility: string;
    moderation_status: string;
    revision: number;
}
export interface AdminPreview {
    id?: string;
    account_id?: string;
    snapshot?: {
        content?: WorkContent;
    };
}
export interface AdminBase extends AdminId {
    account_id: string;
    tenant_id: string;
    upstream_user_id: string | null;
    status: string;
}
export interface AdminReview extends AdminBase {
    publication_id: string;
    snapshot: Snapshot;
    requested_visibility: string;
}
export interface AdminCreator extends AdminBase {
}
export interface AdminReport extends AdminBase {
    target_revision: number|null;
    target_review_id: string|null;
    target_account_id: string;
    target_type: string;
    target_id: string;
}
export interface AdminTicket extends AdminId {
    account_id: string; tenant_id: string; status: string;
    operator_read_at: Date | string | null;
    is_read: boolean;
    cursor_read: boolean;
    cursor_as_of: string;
    cursor_created_at: string;
}
export interface AdminWithdrawal extends AdminBase {
    amount: string | number;
}
export interface AdminEarning extends AdminWithdrawal {
    available_at: Date | string;
    order_id: string;
}
export interface AdminParticipation extends AdminBase {
    review_status: string;
}
export interface AdminResources {
    reviews: AdminReview;
    creators: AdminCreator;
    reports: AdminReport;
    tickets: AdminTicket;
    withdrawals: AdminWithdrawal;
    participations: AdminParticipation;
    earnings: AdminEarning;
}
export type AdminResource = keyof AdminResources;
export type AdminOwned<R extends AdminResource> = AdminResources[R];
// List queries select x.*, account name and tenant; they do not select upstream identity.
export interface AdminResourceRow extends AdminId { account_name: string | null; tenant_id: string; account_id?: string; snapshot?: {content?: WorkContent}; }
export const adminResourceKinds: readonly AdminResource[] = ['reviews', 'creators', 'reports', 'tickets', 'withdrawals', 'participations', 'earnings'];
/** Reads decided before the list validation: the filters, pagination and sort checks run only for the listed reads below. */
export type AdminDirectRead =
    | {name: 'cdk'; claims: string | undefined}
    | {name: 'ticket-events'}
    | {name: 'ticket-receipt'; ticket: string}
    | {name: 'statistics'; view: 'overview' | 'users' | 'trends' | 'model-summary' | 'account'; account: string};
/** What the list validation needs: `resource` is the first path segment and `sortScope` names the sort fields of the list, empty for none. */
export interface AdminListing {
    resource: string;
    sortScope: string;
}
export type AdminListedRead = AdminListing & (
    | {name: 'dashboard-settings'}
    | {name: 'dashboard'}
    | {name: 'publication-stats'; publication: string}
    | {name: 'publications'; publication: string | undefined}
    | {name: 'model-usage'; detail: boolean}
    | {name: 'billing'}
    | {name: 'invite-policy-records'}
    | {name: 'invite-policy'}
    | {name: 'prices'; root: boolean}
    | {name: 'purpose-prices'}
    | {name: 'benefits'}
    | {name: 'payment-offers'}
    | {name: 'badges'}
    | {name: 'notices'}
    | {name: 'creator-revenue'}
    | {name: 'prompt-bindings'}
    | {name: 'guardrail-label-prompts'}
    | {name: 'prompt-tests'}
    | {name: 'tickets'}
    | {name: 'ticket-asset'; ticket: string; asset: string}
    | {name: 'overview'}
    | {name: 'resource'; kind: AdminResource; id: string | undefined}
    | {name: 'accounts'; parts: string[]}
    | {name: 'catalog' | 'activities'}
    | {name: 'unmatched'}
);
export type AdminReadOperation = AdminDirectRead | AdminListedRead;
export type AdminWriteOperation =
    | {name: 'cdk'; revoke: string | undefined}
    | {name: 'dashboard-settings'}
    | {name: 'dashboard-push-weights'}
    | {name: 'publication-takedown'; publication: string}
    | {name: 'invite-policy'; create: boolean}
    | {name: 'prices'}
    | {name: 'purpose-prices'}
    | {name: 'benefits'}
    | {name: 'payment-review'; review: string}
    | {name: 'payment-offers'}
    | {name: 'badges'}
    | {name: 'notices'}
    | {name: 'creator-revenue'}
    | {name: 'prompt-bindings'}
    | {name: 'guardrail-label-prompts'}
    | {name: 'prompt-tests'}
    | {name: 'notice-batch'; batch: string}
    | {name: 'creator-adjustment'; adjustment: string}
    | {name: 'review-decision'; review: string}
    | {name: 'participation-decision'; participation: string}
    | {name: 'earning-settle'; earning: string}
    | {name: 'creator-decision'; creator: string}
    | {name: 'report-resolve'; report: string}
    | {name: 'ticket'; ticket: string; action: 'ensure-review' | 'decision' | 'message'}
    | {name: 'withdrawal-decision'; withdrawal: string}
    | {name: 'accounts'; parts: string[]}
    | {name: 'catalog' | 'activities'; resource: string}
    | {name: 'unmatched'};
/** Which reads run in a read-only snapshot: always, only when paged, or only when the sort needs asset sizes. */
export type AdminSnapshotRead = 'always' | 'paged-accounts' | 'sized-works' | null;
/** The request class the API resolved from the method and path. The raw method and path still travel with the request. */
export interface AdminRoute {
    /** The path is under `/prices`, `/purpose-prices` or `/benefits`, whatever the method: superadmin only. */
    prices: boolean;
    action:
        | {kind: 'audit-links'}
        | {kind: 'credit-receipt'; account: string; operation: string}
        | {kind: 'credit-order'; receipt: boolean}
        | {kind: 'read'; operation: AdminReadOperation; snapshot: AdminSnapshotRead; dashboard: boolean}
        | {kind: 'write'; operation: AdminWriteOperation; audited: boolean};
}
export interface AdminHandleRequest {
    replayOnly?: boolean;
    expectedCaseAttempt?: string;
    actor: AdminActor;
    method: string;
    path: string;
    query: AdminQuery;
    body?: unknown;
    requestId?: unknown;
    route: AdminRoute;
}
export interface AdminReadRequest {
    actor: AdminActor;
    path: string;
    query: AdminQuery;
    tenant: string | null;
    operation: AdminReadOperation;
}
export interface AdminWriteRequest {
    expectedCaseAttempt?: string;
    /** The caller's idempotency key, for the writes that register work under it. */
    requestId?: unknown;
    actor: AdminActor;
    path: string;
    body: unknown;
    tenant: string | null;
    method: string;
    operation: AdminWriteOperation;
}
export interface AdminBilling {
    wallet(account: AdminBillingAccount, options: Record<string, never>): Promise<unknown>;
    entries(account: AdminBillingAccount, options: {
        sort?: string;
        limit: number;
        kinds?:string;
        entryId?:unknown;
        cursor?: string;
    }): Promise<unknown>;
    prices(options: Record<string, never>): Promise<AdminResult>;
    /** Operator-published purpose prices and benefit policies (batch 2). Reads and writes run in the caller's transaction. */
    wallets: {
        readPurposePrices(): Promise<AdminResult>;
        publishPurposePrices(actor: AdminActor, body: unknown): Promise<AdminResult>;
        readBenefits(): Promise<AdminResult>;
        publishBenefits(actor: AdminActor, body: unknown): Promise<AdminResult>;
    };
    setPrice(model: unknown, price: Record<string, unknown>, actor: AdminActor, options: Record<string, never>): Promise<AdminResult>;
    credit(account: {
        id: string;
        tenant_id: string;
        upstream_user_id: string | null;
    }, options: {
        operationId: string;
        amount: number;
        reason: string;
        metadata?: Record<string,unknown>;
    }): Promise<Record<string,unknown>>;
}
export type ModelDistributionView = {state:'unavailable'} | {state:'active';sequence:string;models:{id:string;version:number;display_name:string;pricing_ref:string;guardrail_policy_ref?:string}[]};
export interface AdminScope {
    modelDistribution?: () => Promise<ModelDistributionView>;
    modelSignals?: () => Promise<Map<string, ModelSignalDetails> | null>;
    repository: AdminOperationsRepository;
    requireBilling(): Promise<AdminBilling>;
    /** Badges (batch 4): the operator's view and commands, on the request's own transaction. */
    badges?: import('./badges.js').BadgeRepository;
    promptBindings?: import('./prompt-bindings.js').PromptBindingRepository;
    labelPrompts?: import('./guardrail-label-prompts.js').LabelPromptRepository;
    /** Operator prompt tests (batch 6, C11): the test account's task and its read. */
    promptTests?: import('./prompt-tests.js').PromptTestScope;
    /** System notices (batch 4): the send page, sending, and the work order's decision on a reward batch. */
    notices?: import('../notices/service.js').Notices;
    /** Creator revenue (batch 5): the rules, the days and their totals, and the requests that correct a day. */
    creators?: import('../creators/settlement.js').CreatorSettlement;
    /** Real payments (batch 3): a person's conclusion on a held payment, recorded in the caller's transaction. */
    payments?: {
        conclude(actor: AdminActor, tenant: string | null, id: string, body: unknown): Promise<AdminResult>;
        offers(tenant: string | null): Promise<AdminResult>;
        publishOffers(actor: AdminActor, tenant: string | null, body: unknown): Promise<AdminResult>;
    };
    event(account: string, type: string, resource: string, payload: Record<string, unknown>): Promise<unknown>;
    assets?: {
        storage?: {
            sign(key: string): Promise<string>;
        };
        references(account: {
            id: string;
            tenant_id: string;
            upstream_user_id: string | null;
        }, kind: string, id: string, content: WorkContent, options: {
            publication: boolean;
        }): Promise<unknown>;
    };
    related: {
        dashboardSettings(actor: AdminActor): Promise<AdminResult>;
        changeDashboardSettings(actor: AdminActor, body: Record<string, unknown>): Promise<AdminResult>;
        dashboardRead(input: Omit<AdminReadRequest, 'path' | 'operation'>): Promise<AdminResult>;
        dashboardWrite(input: Omit<AdminWriteRequest, 'method' | 'operation'>): Promise<AdminResult>;
        accountsRead(input: {
            actor: AdminActor;
            parts: string[];
            query: AdminQuery;
            tenant: string | null;
        }): Promise<AdminResult>;
        accountsWrite(input: Omit<AdminWriteRequest, 'path' | 'operation'> & {
            parts: string[];
        }): Promise<AdminResult>;
        changeAccountStatus(actor: AdminActor, target: {
            id: string;
            tenant_id: string;
            product_status: string;
        }, status: string, reason: unknown): Promise<unknown>;
        invitePolicy(tenant: string): Promise<AdminResult>;
        capabilities(): AdminResult;
        adminCatalog(input: Omit<AdminWriteRequest, 'path' | 'operation'> & {
            resource: string;
        }): Promise<AdminResult>;
        adminActivity(input: Omit<AdminWriteRequest, 'path' | 'operation'> & {
            resource: string;
        }): Promise<AdminResult>;
    };
}
export interface AdminUnitOfWork {
    transaction<T>(run: (scope: AdminScope) => Promise<T>, options?: {readOnlySnapshot: boolean}): Promise<T>;
    fingerprint(input: unknown): string;
}
export interface SecurityAuditLink extends Record<string, unknown> {
    bailian_request_id: string;
    account_id: string;
    tenant_id: string;
    conversation_id: string | null;
    card_id: string | null;
    evidence: Record<string, unknown>;
}
export interface AdminOperationsRepository {
    securityAuditLinks(requestIds: string[]): Promise<SecurityAuditLink[]>;
    supportEvents(tenant:string|null,after:number|null):Promise<{items:{seq:number;ticket_id:string}[];cursor:number;reset:boolean}>;
    statistics: import('./data-statistics.js').StatisticsRepository;
    lockGeneration(id:string,tenant:string|null):Promise<{id:string;account_id:string;status:string;product_status:string;has_output:boolean}|undefined>;
    decideGeneration(id:string,status:string,reason:string,actor:string):Promise<AdminId>;
    creatorAttempt(id: string): Promise<string>;
    auditDetailed(values: [
        id: string,
        actor: string,
        tenant: string | null,
        action: string,
        resource: string | null,
        details: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    lockOperator(values: [
        key: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    replay(values: [
        actor: string,
        request: string
    ]): Promise<{
        rows: {
            fingerprint: string;
            result: AdminResult;
        }[];
    }>;
    audit(values: [
        id: string,
        actor: string,
        tenant: string,
        action: string,
        resource: unknown
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    saveReplay(values: [
        actor: string,
        request: string,
        hash: string,
        result: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    owned<R extends AdminResource>(values: [
        resource: string,
        tenant: string | null
    ], resourceKind: R, lock?: boolean): Promise<{
        rows: AdminOwned<R>[];
    }>;
    contentAssets(records: {id:string;account_id:string}[]): Promise<(AdminAsset & {resource_id:string;bytes:number})[]>;
    reviewAssets(values: [
        ids: string[],
        account: string,
        id: string
    ]): Promise<{
        rows: AdminAsset[];
    }>;
    publications(values: [
        tenant: string | null,
        id: string,
        cursor: string,
        status: string,
        search: string,
        limit: number
    ], order?: ListSort,ageRating?:string): Promise<{
        rows: AdminPublication[];
    }>;
    billingRoutes(tenant: string | null): Promise<{rows: {model: string; channel: string; enabled: boolean}[]}>;
    modelUsage(filter: {
        pricingRef?: string; priceRevision?: string;
        userName: string;
        order?: ListSort;
        tenant: string | null; user: string; model: string; cursor: string; entry: string; limit: number;
        request: string; channel: string; status: string; dateFrom: string; dateTo: string;
    }): Promise<{ rows: AdminId[] }>;
    legacyGrantReceipt(actor:string,operation:string,auditId:string):Promise<{resource_id:string;tenant_id:string;result:AdminResult} | undefined>;
    grantReceipt(auditId:string): Promise<{resource_id:string;tenant_id:string;details:AdminResult} | undefined>;
    billingAccount(values: [
        id: string,
        tenant: string | null
    ],lock?:boolean): Promise<{
        rows: AdminBillingAccount[];
    }>;
    executions(values: [
        tenant: string,
        user: string,
        cursor: string,
        limit: number
    ], order?: ListSort,status?:string,channel?:string): Promise<{
        rows: AdminId[];
    }>;
    tickets(values: [
        tenant: string | null,
        limit: number,
        read: boolean | null,
        created: string | null,
        id: string | null,
        status: string,
        asOf: string | null
    ], order?: ListSort,readStatus?:string): Promise<{
        rows: AdminTicket[];
    }>;
    ticketAsset(values: [
        id: string,
        ticket: string
    ]): Promise<{
        rows: AdminAsset[];
    }>;
    pendingOperations(tenant:string|null):Promise<{tickets:number;earnings:number;withdrawals:number;participations:number}>;
    countResources(values: [
        tenant: string | null
    ], resourceKind: AdminResource): Promise<{
        rows: {
            n: number;
        }[];
    }>;
    markTicketRead(values: [
        id: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    ticketMessagePage(values: [
        ticketId: string,
        cursor: string | null,
        limit: number
    ]): Promise<{
        rows: AdminId[];
    }>;
    ticketMessageExists(values: [
        ticketId: string,
        id: string
    ]): Promise<boolean>;
    listResources(values: [
        tenant: string | null,
        cursor: string,
        status: string,
        limit: number,
        ...search: string[]
    ], resourceKind: AdminResource, order?: ListSort): Promise<{
        rows: AdminResourceRow[];
    }>;
    activitiesOrCatalog(values: [
        tenant: string | null,
        cursor: string,
        limit: number
    ], resourceKind: 'activities' | 'catalog', order?: ListSort,facets?:Record<string,string>): Promise<{
        rows: AdminId[];
    }>;
    publicationStats(values: [
        id: string,
        tenant: string | null
    ]): Promise<{
        rows: {
            id: string;
            likes: string;
            conversation_turns: number;
            collections: number;
            heat: number;
        }[];
    }>;
    invitePolicyRecords(tenant: string | null, filter: string, cursor: string, limit: number,order?:ListSort, enabled?:string): Promise<{ hasOwnRule?: boolean; total: number; rows: {sort_value?: string|null; tenant_id: string; bind_reward: string; conversation_reward: string; enabled: boolean; revision: number; updated_at: Date }[] }>;
    saveInvitePolicy(values: [
        tenant: string,
        bind: number,
        conversation: number,
        enabled: boolean,
        actor: string
    ], createOnly?: boolean): Promise<{ rows: {tenant_id:string;revision:number;bind_reward:string;conversation_reward:string;enabled:boolean;updated_by:string;updated_at:Date}[] }>;
    decideParticipation(values: [
        id: string,
        status: unknown,
        reason: unknown,
        actor: string
    ]): Promise<{ rows: Pick<AdminParticipation,'id'|'account_id'|'review_status'>[] }>;
    earningOrder(values: [
        id: string,
        tenant: string | null
    ]): Promise<{
        rows: {
            order_id: string;
        }[];
    }>;
    lockOrder(values: [
        id: string
    ]): Promise<{
        rows: {
            status: string;
        }[];
    }>;
    settleEarning(values: [
        id: string
    ]): Promise<{ rows: Pick<AdminEarning,'id'|'account_id'|'status'|'amount'|'available_at'|'order_id'>[] }>;
    decideCreator(values: [
        id: string,
        status: unknown,
        reason: unknown,
        actor: string
    ]): Promise<{ rows: Pick<AdminCreator,'id'|'account_id'|'status'>[] }>;
    lockAccount(values: [
        id: string
    ]): Promise<{
        rows: {
            id: string;
            tenant_id: string;
            product_status: string;
        }[];
    }>;
    hideReportedVersion(reportId:string, targetId:string, targetType:'post'|'comment'):Promise<boolean>;
    pendingPublicationReview(publicationId:string):Promise<string|null>;
    hideReported(values: [
        id: string
    ], targetType: string): Promise<{
        rows: Record<string, unknown>[];
    }>;
    resolveReport(values: [
        id: string,
        resolution: unknown,
        actor: string,
        conclusion?:unknown,
        disposition?:unknown
    ]): Promise<{ rows: Pick<AdminReport,'id'|'account_id'|'status'|'target_account_id'|'target_type'|'target_id'>[] }>;
    replyTicket(values: [
        id: string,
        ticket: string,
        actor: string,
        text: unknown
    ]): Promise<{
        rows: AdminId[];
    }>;
    archiveTicket(id:string, conclusion?:string):Promise<string|null>;
    closeReviewedTicket(id:string):Promise<void>;
    answerTicket(values: [
        id: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    decideWithdrawal(values: [
        id: string,
        status: string,
        reason: unknown,
        actor: string
    ]): Promise<{ rows: Pick<AdminWithdrawal,'id'|'account_id'|'status'|'amount'>[] }>;
    createCdk(values: readonly CdkCreate[]): Promise<AdminCdk[]>;
    listCdk(filters: CdkListFilters): Promise<AdminCdk[]>;
    cdkOwned(id: string, tenant: string | null): Promise<boolean>;
    listCdkClaims(id: string, tenant: string | null, cursor: CdkCursor | null, limit: number): Promise<CdkClaim[]>;
    revokeCdk(id: string, tenant: string | null, actor: string): Promise<AdminCdk | undefined>;
    lockPublication(values: [
        id: string,
        tenant: string | null
    ]): Promise<{
        rows: AdminPublication[];
    }>;
    cancelReviews(values: [
        id: string,
        reason: string,
        actor: string
    ]): Promise<{
        rows: AdminId[];
    }>;
    deleteReviewReferences(values: [
        account: string,
        ids: string[]
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    withdrawPublication(values: [
        id: string
    ]): Promise<{
        rows: AdminPublication[];
    }>;
    locateReview(values: [
        id: string,
        tenant: string | null
    ]): Promise<{
        rows: {
            publication_id: string;
            account_id: string;
        }[];
    }>;
    lockReviewPublication(values: [
        id: string,
        account: string
    ]): Promise<{
        rows: AdminId[];
    }>;
    approvePublication(values: [
        id: string,
        kind: string | undefined,
        name: string | undefined,
        content: string,
        visibility: string,
        rating: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    rejectPublication(values: [
        id: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    deleteReviewReference(values: [
        account: string,
        id: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    decideReview(values: [
        id: string,
        status: unknown,
        reason: unknown,
        actor: string
    ]): Promise<{ rows: Pick<AdminReview,'id'|'account_id'|'status'|'publication_id'|'snapshot'|'requested_visibility'>[] }>;
}
