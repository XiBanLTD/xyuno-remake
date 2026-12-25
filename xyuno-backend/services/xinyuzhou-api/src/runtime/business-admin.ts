import {legacyAsync} from '../api/failures.js';
import {failureDiagnostic} from '../api/middleware/failure-diagnostic.js';
import {AuditMetrics} from '../business/security-audit/metrics.js';
import {PgAuditMetrics} from '../data/security-audit/metrics.js';
import {auditMetricsAdmin,auditMetricsPath} from '../api/security-audit/metrics.js';
import {GuardrailPolicies} from '../business/moderation/policies.js';
import {PgGuardrailPolicies} from '../data/security-audit/policies.js';
import {guardrailPolicyAdmin} from '../api/security-audit/policies.js';
import {AccountHistory} from '../business/ingest/account-history.js';
import {PgAccountHistory} from '../data/repositories/account-history.js';
import {accountHistoryPath,accountHistoryAdmin} from '../api/ingest/account-history.js';
import {riskSuspension} from '../api/security-audit/risk-suspension.js';
import {modelGuardrailAdminView} from '../api/moderation/model-view.js';
import {RiskReviews} from '../business/security-audit/risk-reviews.js';
import {PgRiskReviewStore} from '../data/security-audit/risk-reviews.js';
import {riskReviewPath,riskReviewAdmin} from '../api/security-audit/risk-reviews.js';
import {aliyunActiveGuardFromEnv} from '../infrastructure/security-audit/aliyun-active.js';
import {createGuardrailRuntime} from './guardrail-runtime.js';
import {registerModeration} from '../api/security-audit/moderation.js';
import {localAuditDatabase,withLocalAuditSource} from './security-audit-local.js';
import {ContentVerifications} from '../business/content-provenance/verifications.js';
import {PgVerificationStore} from '../data/content-provenance/verifications.js';
import {contentVerificationsAdmin} from '../api/content-provenance/verifications.js';
import {contentProvenancePath} from '../api/content-provenance/admin.js';
import {SecurityAudit} from '../business/security-audit/service.js';
import {PgAuditStore} from '../data/security-audit/repository.js';
import {AliyunScanReader} from '../infrastructure/security-audit/aliyun.js';
import {securityAuditAdmin,securityAuditPath} from '../api/security-audit/admin.js';
import {moderationOperationsAdmin,moderationOperationsPath} from '../api/security-audit/operations.js';
import {ModerationOperations} from '../business/security-audit/operations.js';
import {PgModerationOperations} from '../data/security-audit/operations.js';
import { TaxonomyService } from '../business/taxonomy/service.js';
import { PgTaxonomyRepository } from '../data/taxonomy/repository.js';
import { taxonomyPath, taxonomyAdmin, registerTaxonomy } from '../api/taxonomy.js';
import { PgModelCallerRepository } from '../data/model-callers.js';
import { ModelCallerService } from '../business/prompts/callers.js';
import { promptIntegration,promptIntegrationPath } from '../api/prompt-integration.js';
import { supportSockets,type SupportEventPage } from '../api/product/support-socket.js';
import { PgModelConnectionRepository } from '../data/model-connections.js';
import { PromptDeliveryService } from '../business/prompts/delivery.js';
import { HttpPromptDeliveryTransport } from '../infrastructure/prompts-delivery.js';
import type { DeliveryCredential,PromptDeliveryTransport } from '../business/ports/prompt-delivery.js';
import { PgWorkflowStore } from '../data/cases/workflows.js';
import { PromptsService } from '../business/prompts/service.js';
import { PgPromptRepository } from '../data/prompts.js';
import { promptPath, promptsAdmin } from '../api/prompts.js';
import { WorkflowService } from '../business/cases/workflows.js';
import { supportReviewAdmin, supportReviewPath } from '../api/cases/support.js';
import { creditApplication, creditApplicationPath } from '../api/cases/credit-grants.js';
import { workflowAdmin,isWorkflowPath } from '../api/cases/workflows.js';
import { registerCaseResults } from '../api/cases/case-results.js';
import { registerGenerationNotifications } from '../api/cases/generation-notifications.js';
import { pgGenerationNotifications } from '../data/cases/generation-notifications.js';
import { dataAccessSettingsAdmin, dataAccessSettingsPath, registerIngestSettings } from '../api/ingest/ingest-settings.js';
import { IngestSettingsService } from '../business/ingest/ingest-settings.js';
import { PgIngestSettingsStore } from '../data/ingest/ingest-settings.js';
import { dataAccessStatusAdmin, dataAccessStatusPath, registerIngestMetrics } from '../api/ingest/ingest-metrics.js';
import { IngestMetrics } from '../business/ingest/ingest-metrics.js';
import { PgIngestMetricsStore } from '../data/ingest/ingest-metrics.js';
import { reviewerDirectory } from '../infrastructure/auth/workflow-reviewers.js';
import { PgCaseStore } from '../data/cases/repository.js';
import { CaseService } from '../business/cases/service.js';
import { caseAdmin } from '../api/cases/admin.js';
import { caseEnrichmentPeer } from '../api/cases/enrichment.js';
import { caseListener } from '../api/cases/archive-listener.js';
import { accountsLocalAdmin, localAccountRead, registerUserSummaryIngest, userSummaryAdmin, userSummaryPath } from '../api/ingest/user-summaries.js';
import { UserSummaries } from '../business/ingest/user-summaries.js';
import { PgUserSummaryStore } from '../data/ingest/user-summaries.js';
import { AccountDiscovery } from '../business/ingest/account-discovery.js';
import { UserSync } from '../business/ingest/user-sync.js';
import { clientUserData } from '../api/ingest/user-data-reader.js';
import { assertCaseSchema } from '../data/cases/migrations.js';
import type { PoolConfig } from 'pg';
import { createAdminIngress } from '../api/router.js';
import { BusinessError } from '../api/errors.js';
import { readRestrictedSupportEvents,forwardAdmin, type AdminPeer } from '../api/review-http.js';
import { Database } from '../data/database.js';
import { createAdminAuthorization } from './admin-authorization.js';
import { PgModerationQuota } from '../data/security-audit/provider-quota.js';
import { frozenModerationRuntime } from './frozen-moderation.js';

import { ModerationMonitor, moderationNode } from './moderation-monitor.js';
import { moderationMonitorAdmin, moderationMonitorPath } from '../api/security-audit/monitor.js';

import type { AuditLinkReader } from '../business/ports/security-audit.js';
import { LateAuditLinks } from '../business/security-audit/late-links.js';
import { PgLateAuditLinks } from '../data/security-audit/late-links.js';
import { auditAccountBindings } from './security-audit-late-links.js';
import { DashboardProjector, projectorBudget } from '../business/security-audit/dashboard-projector.js';
import { DashboardActivity } from '../business/security-audit/dashboard-activity.js';
import { PgDashboardIndexStore } from '../data/security-audit/dashboard-index-store.js';
import { DashboardRollup, rollupBudgetMs } from '../business/security-audit/dashboard-rollup.js';
import { PgDashboardRollupStore } from '../data/security-audit/dashboard-rollup-store.js';
import { RetentionJob } from '../business/security-audit/retention.js';
import { PgRetentionStore } from '../data/security-audit/retention-store.js';
import { PgRetentionSettingsStore } from '../data/security-audit/retention-settings.js';

// Background timers have no request; log the task with the same redacted error chain as HTTP 5xx.
export function backgroundFailure(task: string) {
    return (error: unknown) => console.error(JSON.stringify({
        event: 'background_failure', service: 'business-admin-server', task,
        timestamp: new Date().toISOString(), failure: failureDiagnostic(error),
    }));
}

export function createBusinessAdmin(
    postgres: string | PoolConfig, management: string, peer: AdminPeer | undefined,
    registrationAppId: string | undefined, caseArchiveToken?:string, promptDelivery?:{credential:DeliveryCredential;transport?:PromptDeliveryTransport},
    frozenModeration?:Parameters<typeof frozenModerationRuntime>[3],
    guardrailPoolMax = 4,
    readTimeoutMs?:number,
    userSyncOptions:{batch:number;concurrency:number;intervalMs:number}={batch:20,concurrency:3,intervalMs:5000},
    // The days are only the defaults for the first initialization of the stored retention settings; intervalMs is for tests only and serviceConfig does not expose it.
    retentionOptions:{auditDays:number;moderationRequestDays:number;intervalMs?:number}={auditDays:180,moderationRequestDays:7},
    // AUDIT_DASHBOARD_TOTAL_CAP: 0 keeps the uncapped detail response; serviceConfig supplies 10,000 unless configured otherwise.
    dashboardTotalCap = 0,
    // AUDIT_DASHBOARD_PROJECTOR_IDLE_SECONDS / _MAX: serviceConfig supplies 60 s and 10,000 unless configured otherwise; max 2,000 turns the speed-up off.
    projectorIdle:{seconds:number;max:number}={seconds:60,max:10000},
    // AUDIT_USERS_FORCE_LEGACY: true reads the user audit list and export from the audit table directly; false (the default) reads the pre-aggregation.
    auditUsersForceLegacy = false,
) {
    const node = moderationNode();
    const db = new Database(postgres,'public',node);
    const monitor = new ModerationMonitor(db,node);
    // Guardrail checks run on their own pool so operator queries on the admin pool cannot starve them.
    const guardrail = createGuardrailRuntime({postgres,poolMax:guardrailPoolMax,node,monitor});
    const {moderation} = guardrail;
    const auditDb=localAuditDatabase(process.env.SECURITY_AUDIT_LOCAL_DATABASE_URL);
    const guardrailPolicies=new GuardrailPolicies(new PgGuardrailPolicies(db));
    // Frozen-work detection is an admin background task and keeps its provider quota on the admin pool.
    const aliyunGuard = aliyunActiveGuardFromEnv(process.env, {quota: new PgModerationQuota(db), observeProvider: monitor.provider});
    const contentVerifications=new ContentVerifications(new PgVerificationStore(auditDb??db),(actor,body)=>forwardAdmin(peer,{actor,method:'POST',path:'/admin/v1/product/content-provenance/inspect',url:new URL('http://local/admin/v1/product/content-provenance/inspect'),body,requestId:undefined}) as Promise<Record<string,unknown>>);
    const taxonomyRepository = new PgTaxonomyRepository(db);
    const taxonomy = new TaxonomyService(taxonomyRepository);
    let taxonomyReady: Promise<void> | undefined;
    const ensureTaxonomyReady = () => taxonomyReady ??= (process.env.BUSINESS_ADMIN_PREPROVISIONED_SCHEMA === '1' ? taxonomyRepository.assertReady() : taxonomyRepository.initialize()).catch(error => { taxonomyReady = undefined; throw error; });
    const promptRepository = new PgPromptRepository(db);
    const prompts = new PromptsService(promptRepository);
    const modelRepository=new PgModelConnectionRepository(db);
    const callerRepository=new PgModelCallerRepository(db);
    const callers=new ModelCallerService(promptRepository,callerRepository,modelRepository);
    const delivery=new PromptDeliveryService(promptRepository,modelRepository,promptDelivery?.transport??new HttpPromptDeliveryTransport(),promptDelivery?.credential);
    let available = false;
    let closed = false;
    const enrich=caseEnrichmentPeer(peer);
    const frozen=caseArchiveToken?frozenModerationRuntime(db,enrich,event=>cases!.receive(event),frozenModeration,aliyunGuard,monitor.retry):undefined;
    const cases:CaseService|undefined=caseArchiveToken?new CaseService(new PgCaseStore(db),enrich,frozen?.policy):undefined;
    const workflows=cases?new WorkflowService(new PgWorkflowStore(db,readTimeoutMs),caseEnrichmentPeer(peer)):undefined;
    const summaryStore=new PgUserSummaryStore(db);
    const userSummaries=new UserSummaries(summaryStore);
    const accountHistory=new AccountHistory(userSummaries,new PgAccountHistory(db));
    const ingestSettings=new IngestSettingsService(new PgIngestSettingsStore(db));
    const ingestMetrics=new IngestMetrics(new PgIngestMetricsStore(db));
    const riskReviews=new RiskReviews(new PgRiskReviewStore(db));
    const moderationOpsStore=new PgModerationOperations(db);
    const moderationOps=new ModerationOperations(moderationOpsStore);
    const auditLinks:AuditLinkReader|undefined=peer?async ids=>{
        const path='/admin/v1/product/security-audit-links';
        const result=await forwardAdmin(peer,{actor:{id:'system:security-audit',role:'superadmin',tenant_id:null},method:'POST',path,url:new URL(path,peer.origin),body:{bailian_request_ids:ids},requestId:undefined}) as {items:import('../business/ports/security-audit.js').AuditLink[]};
        if(!Array.isArray(result.items)||result.items.some(item=>!ids.includes(item.bailian_request_id)||!item.account_id||!item.tenant_id||!item.evidence)||new Set(result.items.map(item=>item.bailian_request_id)).size!==result.items.length)throw new BusinessError(502,'invalid_audit_links','审计关联响应无效，未推进同步水位。');
        return result.items;
    }:undefined;
    // Retention settings always live in the primary business database, also while the audit source is the local rehearsal dataset.
    const retentionSettings=new PgRetentionSettingsStore(db);
    let retentionReady:Promise<void>|undefined;
    // First use writes the environment defaults when nothing is stored yet; later the stored values win and a differing environment value is logged once.
    const ensureRetentionSettings=()=>retentionReady??=(async()=>{
        await retentionSettings.initialize(retentionOptions);
        const stored=await retentionSettings.read();
        if(!stored)throw new Error('Retention settings are not initialized');
        for(const [variable,value] of [['AUDIT_RETENTION_DAYS',stored.audit_days],['MODERATION_REQUEST_RETENTION_DAYS',stored.moderation_request_days]] as const){
            const env=process.env[variable];
            if(env&&Number(env)!==value)console.log(JSON.stringify({event:'audit_retention_env_ignored',variable,env,stored:value}));
        }
    })().catch(error=>{retentionReady=undefined;throw error;});
    const dashboardActivity=new DashboardActivity();
    const securityAudit=new SecurityAudit(new PgAuditStore(auditDb??db,db,readTimeoutMs,dashboardTotalCap,undefined,auditUsersForceLegacy),new AliyunScanReader(),auditLinks,{store:retentionSettings,ensure:ensureRetentionSettings},dashboardActivity);
    const auditBindings=auditAccountBindings(process.env.SECURITY_AUDIT_BAILIAN_ACCOUNT_BINDINGS_JSON??'{}');
    const lateAuditLinks=cases&&!auditDb&&auditLinks&&auditBindings.size
        ? new LateAuditLinks(new PgLateAuditLinks(db),auditLinks,auditBindings) : undefined;
    const auditMetrics=new AuditMetrics(new PgAuditMetrics(auditDb??db));
    const auditMetricsReady=async()=>!auditDb || Boolean((await auditDb.query<{present:boolean}>(
        "SELECT to_regclass('business_archive.moderation_metric_facts') IS NOT NULL present"
    )).rows[0]?.present);
    const health=async()=>{
        available=!closed && await db.ping() && await guardrail.health();
        if (available && process.env.BUSINESS_ADMIN_PREPROVISIONED_SCHEMA === '1') {
            try { await ensureTaxonomyReady(); } catch { available = false; }
        }
        if (available && (cases || aliyunGuard)) {
            try { await assertCaseSchema(db); }
            catch { available=false; }
        }
        return available && !closed;
    };
    async function ensureReady() {
        if (!available && !await health())
            throw new BusinessError(503, 'database_unavailable', '服务暂时无法处理请求，请稍后重试。');
    }
    const ready = ensureReady();
    // The listener may start before the first health probe completes.
    void ready.catch(() => {});
    let promptsReady:Promise<void>|undefined;
    function ensurePromptsReady() {
        if(!promptsReady) promptsReady=(process.env.BUSINESS_ADMIN_PREPROVISIONED_SCHEMA==='1'
            ? db.query('SELECT 1 FROM business_prompt.prompt_schemes, business_prompt.prompt_operations, business_prompt.prompt_audit, business_prompt.prompt_file_records, business_prompt.model_connections, business_prompt.model_connection_creations, business_prompt.prompt_deliveries, business_prompt.model_callers, business_prompt.model_caller_operations LIMIT 0').then(()=>{})
            : promptRepository.initialize().then(()=>modelRepository.initialize()).then(()=>callerRepository.initialize()))
            .catch(error=>{promptsReady=undefined;throw error;});
        return promptsReady;
    }
    // Copies each user's full data from the Client in the background; page reads never call the Client.
    const reader=peer?clientUserData(peer):undefined;
    const sync=reader?new UserSync(summaryStore,reader,{batch:userSyncOptions.batch,concurrency:userSyncOptions.concurrency}):undefined;
    const discovery=peer && reader?new AccountDiscovery(new URL(peer.origin).origin,summaryStore,reader):undefined;
    // Operator commands change data the Client owns. The account is read again right away so the next page load
    // shows the change; if that fails the background sync retries it.
    const accountCommand=/^\/admin\/v1\/product\/accounts\/([^/]+?)(?:\/sk)?\/?$/;
    const refreshAccount=async(id:string)=>{
        try { await userSummaries.requestSync(id,true); if(sync) await sync.refresh(id); } catch { /* the background sync retries */ }
    };
    const requestAfterCommand=async(input:{method:string;path:string},result:unknown)=>{
        if(input.method==='GET') return;
        if(input.method==='POST' && /^\/admin\/v1\/product\/accounts\/batch-suspend\/?$/.test(input.path)){
            const done=((result as {results?:{id?:unknown;status?:unknown}[]}|undefined)?.results??[]).filter(r=>r.status==='succeeded'&&typeof r.id==='string');
            await Promise.all(done.map(r=>userSummaries.requestSync(r.id as string,true).catch(()=>{})));
            return;
        }
        const named=accountCommand.exec(input.path)?.[1];
        const id=named==='create'?(result as {id?:unknown}|undefined)?.id:named&&!['export','batch-suspend'].includes(named)?decodeURIComponent(named):undefined;
        if(typeof id==='string') await refreshAccount(id);
    };
    const route=async(input:Parameters<Parameters<typeof createAdminIngress>[2]>[0])=>{
            if(input.body&&typeof input.body==='object'&&Object.hasOwn(input.body,'risk_source')) return riskSuspension(input,riskReviews,securityAudit,peer,caseArchiveToken,!!auditDb);
            if(input.method==='GET' && /^\/admin\/v1\/product\/prices\/?$/.test(input.path))
                return modelGuardrailAdminView(input.actor,()=>forwardAdmin(peer,input),moderation);
            if(/^\/admin\/v1\/product\/content-provenance\/(?:inspect|verifications)(?:\/|$)/.test(input.path)){
                const result=contentVerificationsAdmin(contentVerifications,input);
                return auditDb?Promise.resolve(result).then(withLocalAuditSource):result;
            }
            if(contentProvenancePath.test(input.path)) return forwardAdmin(peer,input);
            if(riskReviewPath.test(input.path)) return riskReviewAdmin(riskReviews,input);
            if(moderationMonitorPath.test(input.path)) return moderationMonitorAdmin(input,providerDays=>{
                if(!cases) throw new BusinessError(503,'case_archive_required','审核运行监控需要案卷归档。');
                return monitor.store.read(providerDays);
            });
            if(moderationOperationsPath.test(input.path)) {
                if(!cases) throw new BusinessError(503,'case_archive_required','安全审核运营需要案卷归档。');
                if(auditDb && input.method!=='GET') throw new BusinessError(409,'local_audit_read_only','当前来源只允许查询。');
                return moderationOperationsAdmin(moderationOps,input);
            }
            if(/^\/admin\/v1\/product\/security-audit\/guardrail-policies(?:\/|$)/.test(input.path))
                return guardrailPolicyAdmin(guardrailPolicies,input);
            if(auditMetricsPath.test(input.path)) {
                if(auditDb && !(await auditMetricsReady()))
                    throw new BusinessError(503,'audit_metrics_unavailable','当前安全审计来源的统计尚未初始化。');
                const exporting=/\/records\/export\/?$/.test(input.path) && input.method==='GET';
                if(!exporting) return auditMetricsAdmin(auditMetrics,input);
                return legacyAsync(async ()=>{
                    securityAudit.requireExport(input.actor);
                    const value=await auditMetricsAdmin(auditMetrics,input);
                    const count=value && 'record_count' in value ? Number(value.record_count) : 0;
                    await securityAudit.recordExport(input.actor,input.url.searchParams.get('tenant_id')??input.actor.tenant_id??null,'moderation_metrics',count);
                    return value;
                });
            }
            if(securityAuditPath.test(input.path)){
                if(auditDb&&input.method!=='GET')throw new BusinessError(409,'local_audit_read_only','当前为脱敏演练数据集，接入设置与供应商同步请切回真实来源后操作。');
                const result=securityAuditAdmin(securityAudit,input);
                return auditDb?Promise.resolve(result).then(withLocalAuditSource):result;
            }
            if(taxonomyPath.test(input.path)) return ensureTaxonomyReady().then(() => taxonomyAdmin(taxonomy,input));
            if(promptPath.test(input.path)) return ensurePromptsReady().then(()=>promptsAdmin(prompts,input,delivery,callers));
            if(accountHistoryPath.test(input.path)) {
                if(!cases) throw new BusinessError(503,'case_archive_required','用户历史需要先启用案卷归档。');
                return accountHistoryAdmin(accountHistory,input);
            }
            if(userSummaryPath.test(input.path)) return userSummaryAdmin(userSummaries,input);
            if(dataAccessSettingsPath.test(input.path)) return dataAccessSettingsAdmin(ingestSettings,input);
            if(dataAccessStatusPath.test(input.path)) return dataAccessStatusAdmin(ingestMetrics,input);
            // Account lists, exports and details come from the local copy; commands and their panels still go to the Client.
            if(localAccountRead(input)) return accountsLocalAdmin(userSummaries,input);
            if(creditApplicationPath.test(input.path)) return creditApplication(workflows,peer,input);
            if(supportReviewPath(input)) return supportReviewAdmin(workflows,peer,input);
            if(isWorkflowPath(input.path)){
                if(!cases || !workflows) throw new BusinessError(503,'case_archive_required','工单流程需要先启用案卷归档。');
                return workflowAdmin(workflows,cases,peer,input,reviewerDirectory(management,input.operatorAuthorization,input.actor),caseArchiveToken);
            }
            if(!cases && ['POST','PATCH'].includes(input.method) &&
                /^\/admin\/v1\/product\/(?:(?:creators|reviews)\/[^/]+\/decision|reports\/[^/]+\/resolve)\/?$/.test(input.path))
                throw new BusinessError(503,'case_archive_required','工单审批需要先启用案卷归档。');
            return cases?caseAdmin(cases,peer,input):forwardAdmin(peer,input);
    };
    const authorization=createAdminAuthorization(management,async token=>{
        const page=await readRestrictedSupportEvents(peer,token,null) as SupportEventPage;
        return {id:page.actor_id,role:'admin',tenant_id:page.scope.tenant_id,access:'review_tickets'};
    });
    const support=supportSockets(async(token,after)=>{
        await ensureReady();
        if(token.startsWith('mk-ops-'))return await readRestrictedSupportEvents(peer,token,after) as SupportEventPage;
        const actor=await authorization.administrator({headers:{authorization:'Bearer '+token}});
        const url=new URL('/admin/v1/product/tickets/events','http://localhost');
        if(after!==null)url.searchParams.set('after_seq',String(after));
        const page=await forwardAdmin(peer,{actor,method:'GET',path:url.pathname,url,body:{},requestId:undefined,operatorAuthorization:'Bearer '+token});
        const fresh=await authorization.administrator({headers:{authorization:'Bearer '+token}});
        if(fresh.id!==actor.id || fresh.role!==actor.role || fresh.tenant_id!==actor.tenant_id)throw new BusinessError(403,'permission_denied','权限已变更。');
        return {...page as Omit<SupportEventPage,'actor_id'>,actor_id:actor.id};
    },1);
    const ingress = createAdminIngress(authorization, registrationAppId,
        async input => {const result=await route(input);await requestAfterCommand(input,result);return result;});
    let syncing:Promise<unknown>|undefined;
    const syncTimer=sync?setInterval(()=>{
        if(syncing||closed) return;
        syncing=ensureReady().then(async()=>{await discovery?.tick();return sync.tick();}).catch(backgroundFailure('user_data_sync'))
            .finally(()=>{syncing=undefined;});
    },userSyncOptions.intervalMs):undefined;
    syncTimer?.unref();
    // Expired statistics are removed hourly (day values after 60 days, minute values after 7 days), and notice read marks after 180 days.
    let expiring:Promise<unknown>|undefined;
    const expiryTimer=cases?setInterval(()=>{
        if(expiring||closed) return;
        expiring=ensureReady().then(async()=>{await ingestMetrics.expire();await workflows?.purgeNoticeReads();}).catch(backgroundFailure('metric_expiry'))
            .finally(()=>{expiring=undefined;});
    },3600000):undefined;
    expiryTimer?.unref();
    let auditSyncing:Promise<unknown>|undefined;
    const auditTimer=setInterval(()=>{
        if(auditDb||auditSyncing||closed)return;
        auditSyncing=ensureReady().then(()=>securityAudit.sync()).catch(backgroundFailure('security_audit_sync')).finally(()=>{auditSyncing=undefined;});
    },1000);
    auditTimer.unref();
    // The dashboard index lives next to the audit records, so it is projected on the database that holds them.
    const projector=new DashboardProjector(new PgDashboardIndexStore(auditDb??db));
    // The hourly pre-aggregation of the summary is rebuilt right after each projector trigger, on the same database and in the same guarded run.
    const rollup=new DashboardRollup(new PgDashboardRollupStore(auditDb??db));
    let projecting:Promise<unknown>|undefined;
    const projectorTimer=setInterval(()=>{
        if(projecting||closed)return;
        projecting=ensureReady().then(async()=>{
            await projector.tick(projectorBudget(dashboardActivity,projectorIdle.seconds,projectorIdle.max)).catch(backgroundFailure('dashboard_projection'));
            // A failed rebuild leaves its hour in the change log: the summary reads that hour from the projection table instead.
            await rollup.run(rollupBudgetMs(dashboardActivity,projectorIdle.seconds)).catch(backgroundFailure('dashboard_rollup'));
        }).catch(backgroundFailure('dashboard_projection')).finally(()=>{projecting=undefined;});
    },1000);
    projectorTimer.unref();
    // Cleanup deletes audit records, so it never runs on the read-only local rehearsal dataset (auditDb).
    const retention=auditDb?undefined:new RetentionJob(new PgRetentionStore(db),{settings:async()=>{
        await ensureRetentionSettings();
        const stored=await retentionSettings.read();
        if(!stored)throw new Error('Retention settings are not initialized');
        return {auditDays:stored.audit_days,moderationRequestDays:stored.moderation_request_days};
    }});
    let retaining:Promise<unknown>|undefined;
    const retentionTimer=retention?setInterval(()=>{
        if(retaining||closed)return;
        retaining=ensureReady().then(()=>retention.run()).catch(backgroundFailure('audit_retention')).finally(()=>{retaining=undefined;});
    },retentionOptions.intervalMs??3600000):undefined;
    retentionTimer?.unref();
    let linkingAudit:Promise<void>|undefined;
    const lateAuditTimer=lateAuditLinks?setInterval(()=>{
        if(closed||linkingAudit)return;
        linkingAudit=ensureReady().then(()=>lateAuditLinks.tick())
            .catch(backgroundFailure('late_audit_association'))
            .finally(()=>{linkingAudit=undefined;});
    },10000):undefined;
    lateAuditTimer?.unref();
    const outageWindow=Number(process.env.GUARDRAIL_ALERT_WINDOW_MINUTES??5);
    const outageMinimum=Number(process.env.GUARDRAIL_ALERT_MIN_FAILURES??3);
    const outageSpan=Number(process.env.GUARDRAIL_ALERT_MIN_SPAN_SECONDS??60);
    if (!Number.isInteger(outageWindow)||outageWindow<1||outageWindow>60||
        !Number.isInteger(outageMinimum)||outageMinimum<2||outageMinimum>100||
        !Number.isInteger(outageSpan)||outageSpan<1||outageSpan>=outageWindow*60)
        throw Error('Invalid guardrail alert thresholds');
    let alertsScanning:Promise<void>|undefined;
    const alertsTimer=cases&&!auditDb?setInterval(()=>{
        if(closed||alertsScanning) return;
        alertsScanning=ensureReady().then(()=>moderationOpsStore.scanOutages(outageWindow,outageMinimum,outageSpan))
            .catch(backgroundFailure('moderation_alert_scan'))
            .finally(()=>{alertsScanning=undefined;});
    },10000):undefined;
    alertsTimer?.unref();
    let monitoring:Promise<void>|undefined;
    const monitorTimer=(cases||aliyunGuard)?setInterval(()=>{
        if(closed||monitoring) return;
        monitoring=ensureReady().then(()=>monitor.flush())
            .catch(backgroundFailure('moderation_monitor_publish'))
            .finally(()=>{monitoring=undefined;});
    },5000):undefined;
    monitorTimer?.unref();
    let frozenRunning:Promise<void>|undefined;
    const frozenTimer=frozen?setInterval(()=>{
        if(closed||frozenRunning) return;
        frozenRunning=ensureReady().then(()=>frozen.worker.drain(()=>!closed)).catch(error=>{
            const failures=error instanceof AggregateError ? error.errors : [error];
            for(const _ of failures) monitor.workerFailure();
            backgroundFailure('frozen_moderation')(error);
        })
            .finally(()=>{frozenRunning=undefined;});
    },1000):undefined;
    frozenTimer?.unref();
    return {
        db, ready,
        upgradeSupport:support.upgrade,closeSupportSockets:support.close,
        health,
        caseListener(token:string) {
            if(!cases || token!==caseArchiveToken) throw Error('Business case archive is not configured');
            return caseListener(token,async event=>{await ensureReady();await cases.receive(event);},
                app=>{registerModeration(app,moderation,ensureReady,monitor.request);registerTaxonomy(app,taxonomy,async()=>{await ensureReady();await ensureTaxonomyReady();});registerUserSummaryIngest(app,userSummaries,ensureReady);registerIngestSettings(app,ingestSettings,ensureReady);
                    registerIngestMetrics(app,ingestMetrics,ensureReady);
                    if(workflows) {
                        registerCaseResults(app,workflows,ensureReady);
                        registerGenerationNotifications(app,pgGenerationNotifications(db),ensureReady);
                    }});
        },
        async route(...args: Parameters<typeof ingress>) {
            await ensureReady();
            if(promptIntegrationPath.test(args[1].pathname)){await ensurePromptsReady();return promptIntegration(callers,args[0],args[1],args[3]);}
            return ingress(...args);
        },
        close: async () => { support.close(); closed = true; available = false; clearInterval(syncTimer); clearInterval(expiryTimer); clearInterval(auditTimer); clearInterval(projectorTimer); clearInterval(retentionTimer); clearInterval(lateAuditTimer); clearInterval(alertsTimer); await alertsScanning; clearInterval(frozenTimer); clearInterval(monitorTimer); await frozenRunning; await monitoring;
            if(cases||aliyunGuard) await monitor.flush().catch(backgroundFailure('moderation_monitor_shutdown_publish')); await auditSyncing; await projecting; await retaining; await linkingAudit; await syncing; await expiring; await auditDb?.close(); await guardrail.close(); return db.close(); },
    };
}
