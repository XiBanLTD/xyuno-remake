import type { IncomingMessage, ServerResponse } from 'node:http';
import type express from 'express';
import type { AdminRequest } from './router.js';
import { BusinessError } from './errors.js';
import { legacyAsync } from './failures.js';
import { forwardAdmin, type AdminPeer } from './review-http.js';
import { runSegments, when, type Segment } from './route-table.js';
import { riskSuspension } from './security-audit/risk-suspension.js';
import { modelGuardrailAdminView } from './moderation/model-view.js';
import { contentVerificationsAdmin } from './content-provenance/verifications.js';
import { contentProvenancePath } from './content-provenance/admin.js';
import { riskReviewPath, riskReviewAdmin } from './security-audit/risk-reviews.js';
import { moderationMonitorPath, moderationMonitorAdmin } from './security-audit/monitor.js';
import { moderationOperationsPath, moderationOperationsAdmin } from './security-audit/operations.js';
import { guardrailPolicyAdmin } from './security-audit/policies.js';
import { auditMetricsPath, auditMetricsAdmin } from './security-audit/metrics.js';
import { securityAuditPath, securityAuditAdmin } from './security-audit/admin.js';
import { taxonomyPath, taxonomyAdmin } from './taxonomy.js';
import { promptPath, promptsAdmin } from './prompts.js';
import { promptIntegrationPath, promptIntegration } from './prompt-integration.js';
import { accountHistoryPath, accountHistoryAdmin } from './ingest/account-history.js';
import { userSummaryPath, userSummaryAdmin, localAccountRead, accountsLocalAdmin } from './ingest/user-summaries.js';
import { dataAccessSettingsPath, dataAccessSettingsAdmin } from './ingest/ingest-settings.js';
import { dataAccessStatusPath, dataAccessStatusAdmin } from './ingest/ingest-metrics.js';
import { creditApplicationPath, creditApplication } from './cases/credit-grants.js';
import { supportReviewPath, supportReviewAdmin } from './cases/support.js';
import { isWorkflowPath, workflowAdmin } from './cases/workflows.js';
import { caseAdmin } from './cases/admin.js';
import { registerModeration } from './security-audit/moderation.js';
import { registerTaxonomy } from './taxonomy.js';
import { registerUserSummaryIngest } from './ingest/user-summaries.js';
import { registerIngestSettings } from './ingest/ingest-settings.js';
import { registerIngestMetrics } from './ingest/ingest-metrics.js';
import { registerCaseResults } from './cases/case-results.js';
import { registerGenerationNotifications } from './cases/generation-notifications.js';
import type { GenerationNotificationExchange } from '../shared/generation-notifications.js';
import type { RiskReviews } from '../business/security-audit/risk-reviews.js';
import type { SecurityAudit } from '../business/security-audit/service.js';
import type { AuditMetrics } from '../business/security-audit/metrics.js';
import type { GuardrailPolicies } from '../business/moderation/policies.js';
import type { ModerationService } from '../business/moderation/service.js';
import type { ModerationOperations } from '../business/security-audit/operations.js';
import type { ContentVerifications } from '../business/content-provenance/verifications.js';
import type { TaxonomyService } from '../business/taxonomy/service.js';
import type { PromptsService } from '../business/prompts/service.js';
import type { PromptDeliveryService } from '../business/prompts/delivery.js';
import type { ModelCallerService } from '../business/prompts/callers.js';
import type { AccountHistory } from '../business/ingest/account-history.js';
import type { UserSummaries } from '../business/ingest/user-summaries.js';
import type { IngestSettingsService } from '../business/ingest/ingest-settings.js';
import type { IngestMetrics } from '../business/ingest/ingest-metrics.js';
import type { CaseService } from '../business/cases/service.js';
import type { WorkflowService, ReviewerDirectory } from '../business/cases/workflows.js';

/** What the Business Admin path table needs; the composition root builds and owns every one of them. */
export interface BusinessAdminRoutes {
    peer: AdminPeer | undefined;
    caseArchiveToken: string | undefined;
    /** True while the audit source is the local rehearsal database: its queries are read only and its results carry the source. */
    localAudit: boolean;
    riskReviews: RiskReviews;
    securityAudit: SecurityAudit;
    auditMetrics: AuditMetrics;
    guardrailPolicies: GuardrailPolicies;
    moderation: ModerationService;
    moderationOps: ModerationOperations;
    contentVerifications: ContentVerifications;
    taxonomy: TaxonomyService;
    prompts: PromptsService;
    delivery: PromptDeliveryService;
    callers: ModelCallerService;
    accountHistory: AccountHistory;
    userSummaries: UserSummaries;
    ingestSettings: IngestSettingsService;
    ingestMetrics: IngestMetrics;
    cases: CaseService | undefined;
    workflows: WorkflowService | undefined;
    readMonitor(providerDays: 1 | 7 | 30): Promise<unknown>;
    auditMetricsReady(): Promise<boolean>;
    ensureTaxonomyReady(): Promise<void>;
    ensurePromptsReady(): Promise<void>;
    withLocalAuditSource(result: unknown): unknown;
    reviewers(operatorAuthorization: string | undefined, actor: AdminRequest['actor']): ReviewerDirectory;
}
const pricesPath = /^\/admin\/v1\/product\/prices\/?$/;
const contentVerificationPath = /^\/admin\/v1\/product\/content-provenance\/(?:inspect|verifications)(?:\/|$)/;
const guardrailPolicyPath = /^\/admin\/v1\/product\/security-audit\/guardrail-policies(?:\/|$)/;
const metricsExportPath = /\/records\/export\/?$/;
const approvalDecisionPath = /^\/admin\/v1\/product\/(?:(?:creators|reviews)\/[^/]+\/decision|reports\/[^/]+\/resolve)\/?$/;

/**
 * Orders the administrator paths this role answers itself. A request that no route claims goes to the case service or, without the case
 * archive, to the Client. The order is the order of the checks it replaces: prefixes that overlap are listed from the more to the less specific.
 */
export function createBusinessAdminRoute(deps: BusinessAdminRoutes) {
    const { peer, cases, workflows, caseArchiveToken, localAudit } = deps;
    const segments: Segment<AdminRequest>[] = [{
        name: 'business-admin',
        routes: [
            // Q13/D3 (T13-11): a path with an empty segment (`//`) is answered 404 here, before any local read or any call to the Client.
            when(input => input.path.includes('//'), () => {
                throw new BusinessError(404, 'not_found', '运营接口不存在。');
            }),
            when(input => !!input.body && typeof input.body === 'object' && Object.hasOwn(input.body, 'risk_source'), input =>
                riskSuspension(input, deps.riskReviews, deps.securityAudit, peer, caseArchiveToken, localAudit)),
            when(input => input.method === 'GET' && pricesPath.test(input.path), input =>
                modelGuardrailAdminView(input.actor, () => forwardAdmin(peer, input), deps.moderation)),
            when(input => contentVerificationPath.test(input.path), input => {
                const result = contentVerificationsAdmin(deps.contentVerifications, input);
                return localAudit ? Promise.resolve(result).then(deps.withLocalAuditSource) : result;
            }),
            when(input => contentProvenancePath.test(input.path), input => forwardAdmin(peer, input)),
            when(input => riskReviewPath.test(input.path), input => riskReviewAdmin(deps.riskReviews, input)),
            when(input => moderationMonitorPath.test(input.path), input => moderationMonitorAdmin(input, providerDays => {
                if (!cases) throw new BusinessError(503, 'case_archive_required', '审核运行监控需要案卷归档。');
                return deps.readMonitor(providerDays);
            })),
            when(input => moderationOperationsPath.test(input.path), input => {
                if (!cases) throw new BusinessError(503, 'case_archive_required', '安全审核运营需要案卷归档。');
                if (localAudit && input.method !== 'GET') throw new BusinessError(409, 'local_audit_read_only', '当前来源只允许查询。');
                return moderationOperationsAdmin(deps.moderationOps, input);
            }),
            when(input => guardrailPolicyPath.test(input.path), input => guardrailPolicyAdmin(deps.guardrailPolicies, input)),
            when(input => auditMetricsPath.test(input.path), async input => {
                if (localAudit && !(await deps.auditMetricsReady()))
                    throw new BusinessError(503, 'audit_metrics_unavailable', '当前安全审计来源的统计尚未初始化。');
                const exporting = metricsExportPath.test(input.path) && input.method === 'GET';
                if (!exporting) return auditMetricsAdmin(deps.auditMetrics, input);
                return legacyAsync(async () => {
                    deps.securityAudit.requireExport(input.actor);
                    const value = await auditMetricsAdmin(deps.auditMetrics, input);
                    const count = value && 'record_count' in value ? Number(value.record_count) : 0;
                    await deps.securityAudit.recordExport(input.actor, input.url.searchParams.get('tenant_id') ?? input.actor.tenant_id ?? null, 'moderation_metrics', count);
                    return value;
                });
            }),
            when(input => securityAuditPath.test(input.path), input => {
                if (localAudit && input.method !== 'GET') throw new BusinessError(409, 'local_audit_read_only', '当前为脱敏演练数据集，接入设置与供应商同步请切回真实来源后操作。');
                const result = securityAuditAdmin(deps.securityAudit, input);
                return localAudit ? Promise.resolve(result).then(deps.withLocalAuditSource) : result;
            }),
            when(input => taxonomyPath.test(input.path), input => deps.ensureTaxonomyReady().then(() => taxonomyAdmin(deps.taxonomy, input))),
            when(input => promptPath.test(input.path), input => deps.ensurePromptsReady().then(() => promptsAdmin(deps.prompts, input, deps.delivery, deps.callers))),
            when(input => accountHistoryPath.test(input.path), input => {
                if (!cases) throw new BusinessError(503, 'case_archive_required', '用户历史需要先启用案卷归档。');
                return accountHistoryAdmin(deps.accountHistory, input);
            }),
            when(input => userSummaryPath.test(input.path), input => userSummaryAdmin(deps.userSummaries, input)),
            when(input => dataAccessSettingsPath.test(input.path), input => dataAccessSettingsAdmin(deps.ingestSettings, input)),
            when(input => dataAccessStatusPath.test(input.path), input => dataAccessStatusAdmin(deps.ingestMetrics, input)),
            // A command naming an account that cannot be decoded is refused before anything is forwarded: the account is requested again afterwards by its decoded id.
            when(input => input.method !== 'GET' && undecodableAccount(input.path), () => {
                throw new BusinessError(400, 'invalid_account', '客户账号编号无效。');
            }),
            // Account lists, exports and details come from the local copy; commands and their panels still go to the Client.
            when(input => localAccountRead(input), input => accountsLocalAdmin(deps.userSummaries, input)),
            when(input => creditApplicationPath.test(input.path), input => creditApplication(workflows, peer, input)),
            when(input => supportReviewPath(input), input => supportReviewAdmin(workflows, peer, input)),
            when(input => isWorkflowPath(input.path), input => {
                if (!cases || !workflows) throw new BusinessError(503, 'case_archive_required', '工单流程需要先启用案卷归档。');
                return workflowAdmin(workflows, cases, peer, input, deps.reviewers(input.operatorAuthorization, input.actor), caseArchiveToken);
            }),
            when(input => !cases && ['POST', 'PATCH'].includes(input.method) && approvalDecisionPath.test(input.path), () => {
                throw new BusinessError(503, 'case_archive_required', '工单审批需要先启用案卷归档。');
            }),
            when(() => true, input => cases ? caseAdmin(cases, peer, input) : forwardAdmin(peer, input)),
        ],
    }];
    return (input: AdminRequest) => runSegments(segments, input);
}

const accountCommand = /^\/admin\/v1\/product\/accounts\/([^/]+?)(?:\/sk)?\/?$/;
const batchSuspendPath = /^\/admin\/v1\/product\/accounts\/batch-suspend\/?$/;
function undecodableAccount(path: string) {
    const named = accountCommand.exec(path)?.[1];
    if (!named || ['create', 'export', 'batch-suspend'].includes(named)) return false;
    try { decodeURIComponent(named); return false; } catch { return true; }
}
export type AccountRefresh = { batch: string[] } | { account: string } | undefined;
/**
 * The accounts an operator command changed, from the request and the Client's reply: the ones a batch suspension reports as succeeded,
 * the one a creation returns, or the one named in the path. Reads and every other path change none.
 */
export function accountsChangedBy(input: { method: string; path: string }, result: unknown): AccountRefresh {
    if (input.method === 'GET') return undefined;
    if (input.method === 'POST' && batchSuspendPath.test(input.path)) {
        const done = ((result as { results?: { id?: unknown; status?: unknown }[] } | undefined)?.results ?? []).filter(r => r.status === 'succeeded' && typeof r.id === 'string');
        return { batch: done.map(r => r.id as string) };
    }
    const named = accountCommand.exec(input.path)?.[1];
    const id = named === 'create' ? (result as { id?: unknown } | undefined)?.id : named && !['export', 'batch-suspend'].includes(named) ? decodeURIComponent(named) : undefined;
    return typeof id === 'string' ? { account: id } : undefined;
}

type IngressArguments = [req: IncomingMessage, url: URL, body: unknown, res: ServerResponse];
/**
 * The entry of the role: prompt integration (outside operator authentication) is answered before the operator ingress; everything else
 * goes through it. The database gate comes first for both.
 */
export function createBusinessAdminEntry(deps: {
    ready(): Promise<void>;
    promptsReady(): Promise<void>;
    callers: ModelCallerService;
    ingress(...args: IngressArguments): Promise<unknown>;
}) {
    const segments: Segment<IngressArguments>[] = [{
        name: 'business-admin-entry',
        routes: [
            when(args => promptIntegrationPath.test(args[1].pathname), async args => {
                await deps.promptsReady();
                return promptIntegration(deps.callers, args[0], args[1], args[3]);
            }),
            when(() => true, args => deps.ingress(...args)),
        ],
    }];
    return async (...args: IngressArguments) => {
        await deps.ready();
        return runSegments(segments, args);
    };
}

/** What the internal case archive listener mounts next to its own routes. */
export interface BusinessListenerRoutes {
    moderation: ModerationService;
    observeModeration: Parameters<typeof registerModeration>[3];
    taxonomy: TaxonomyService;
    userSummaries: UserSummaries;
    ingestSettings: IngestSettingsService;
    ingestMetrics: IngestMetrics;
    workflows: WorkflowService | undefined;
    generationNotifications(): GenerationNotificationExchange;
    ready(): Promise<void>;
    taxonomyReady(): Promise<void>;
}
/** Express keeps the order of the calls: the moderation observer first, then the routes in the order of this list. */
export function registerBusinessListenerRoutes(app: express.Express, deps: BusinessListenerRoutes) {
    registerModeration(app, deps.moderation, deps.ready, deps.observeModeration);
    registerTaxonomy(app, deps.taxonomy, async () => { await deps.ready(); await deps.taxonomyReady(); });
    registerUserSummaryIngest(app, deps.userSummaries, deps.ready);
    registerIngestSettings(app, deps.ingestSettings, deps.ready);
    registerIngestMetrics(app, deps.ingestMetrics, deps.ready);
    if (deps.workflows) {
        registerCaseResults(app, deps.workflows, deps.ready);
        registerGenerationNotifications(app, deps.generationNotifications(), deps.ready);
    }
}
