import type {ListSort} from './list-sort.js';
export type { ImageContent } from '../assets/images.js';
import type { CaseArchiveEvent } from '../../shared/case-archive.js';
import type { ModerationRoute } from './moderation-routing.js';
import type { FrozenPolicy } from './frozen-moderation.js';
export type CaseDomain = CaseArchiveEvent['domain'];
export type JsonObject = Record<string, unknown>;
export type Scope = { id: string; role: string; tenant_id?: string | null };
export interface ArchivedCase {
    sort_value?: string|null;
    structured_bytes?:string|null;
    work_order_id?:string|null;
    approved_at?:string|null;
    domain: CaseDomain;
    case_id: string;
    attempt_id: string;
    tenant_id: string;
    account_id: string;
    status: string;
    evidence: JsonObject;
    outcome: JsonObject;
    source_version: string;
}
export interface CaseCommand {
    workflowOrderId?:string;
    actor: Scope;
    method: string;
    path: string;
    body: unknown;
    key: string;
    fingerprint: string;
    operation:string;
}
export interface Decision {
    id: string;
    attempt_id: string;
    state: 'sending' | 'applied' | 'unknown' | 'refused';
}
export interface CaseModeration {
    frozen_digest:string;
    policy_version:string;
    mode:"observe"|"enforce";
    route:ModerationRoute;
}
/** Candidate filter for the review keyword search: the archived text fields contain `text`, or the case belongs to one of `accountIds`. */
export interface CaseSearch {
    text: string;
    accountIds: readonly string[];
}
export interface CaseStore {
    publishedOrders(reviewIds:string[],tenant:string|null,viewer?:string):Promise<{review_id:string;work_order_id:string}[]>;
    history(domain:CaseDomain, id:string, tenant:string|null, cursor:string, limit:number,viewer?:string):Promise<ArchivedCase[]>;
    decisions(domain:CaseDomain,id:string,attempts:string[],tenant:string|null):Promise<JsonObject[]>;
    receive(event: CaseArchiveEvent, digest: string, moderation?: CaseModeration, policy?:FrozenPolicy): Promise<void>;
    current(domain: CaseDomain, id: string, tenant: string | null,viewer?:string): Promise<ArchivedCase | undefined>;
    list(domain: CaseDomain, tenant: string | null, cursor: string, status: string, limit: number,viewer?:string,order?:ListSort,visibility?:string,targetType?:string,search?:CaseSearch): Promise<ArchivedCase[]>;
    reserve(item: ArchivedCase, command: CaseCommand): Promise<Decision>;
    finish(id: string, state: 'applied' | 'refused' | 'unknown', result: unknown): Promise<void>;
    refuseConflictingReplay(command: CaseCommand): Promise<void>;
    confirmReplay(command: CaseCommand, result: unknown): Promise<void>;
}
export interface LiveCaseFields {
    id: string;
    account_name: string | null;
    upstream_user_id: string | null;
    review_assets?: JsonObject;
}
export type EnrichCases = (actor: Scope, domain: CaseDomain, ids: string[], previews?:boolean, mediaOwner?:string) => Promise<LiveCaseFields[]>;
export interface CaseAccountMatches {
    ids: string[];
    /** More than `limit` accounts matched; `ids` is incomplete and the caller must not rely on it. */
    truncated: boolean;
}
/** Accounts in the actor's scope whose current name contains `text` (case-folded), at most `limit` of them. */
export type SearchCaseAccounts = (actor: Scope, domain: CaseDomain, text: string, limit: number) => Promise<CaseAccountMatches>;
