import {RiskReviews} from '../business/security-audit/risk-reviews.js';
import {PgRiskReviewStore} from '../data/security-audit/risk-reviews.js';
import {riskReviewPath,riskReviewAdmin} from '../api/security-audit/risk-reviews.js';
import {ModerationService,type ModerationPolicy} from '../business/moderation/service.js';
import {GatewayTextDetector} from '../infrastructure/security-audit/text-detector.js';
import {PgModerationStore} from '../data/security-audit/moderation.js';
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

export function createBusinessAdmin(
    postgres: string | PoolConfig, management: string, peer: AdminPeer | undefined,
    registrationAppId: string | undefined, caseArchiveToken?:string, promptDelivery?:{credential:DeliveryCredential;transport?:PromptDeliveryTransport},
) {
    const db = new Database(postgres, 'public');
    const auditDb=localAuditDatabase(process.env.SECURITY_AUDIT_LOCAL_DATABASE_URL);
    const moderation=new ModerationService(JSON.parse(process.env.GUARDRAIL_POLICIES_JSON??'[]') as ModerationPolicy[],new GatewayTextDetector(process.env.GUARDRAIL_GATEWAY_URL,process.env.GUARDRAIL_GATEWAY_TOKEN),new PgModerationStore(db));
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
    const cases=caseArchiveToken?new CaseService(new PgCaseStore(db),caseEnrichmentPeer(peer)):undefined;
    const workflows=cases?new WorkflowService(new PgWorkflowStore(db),caseEnrichmentPeer(peer)):undefined;
    const summaryStore=new PgUserSummaryStore(db);
    const userSummaries=new UserSummaries(summaryStore);
    const ingestSettings=new IngestSettingsService(new PgIngestSettingsStore(db));
    const ingestMetrics=new IngestMetrics(new PgIngestMetricsStore(db));
    const riskReviews=new RiskReviews(new PgRiskReviewStore(db));
    const securityAudit=new SecurityAudit(new PgAuditStore(auditDb??db),new AliyunScanReader(),peer?async ids=>{
        const path='/admin/v1/product/security-audit-links';
        const result=await forwardAdmin(peer,{actor:{id:'system:security-audit',role:'superadmin',tenant_id:null},method:'POST',path,url:new URL(path,peer.origin),body:{bailian_request_ids:ids},requestId:undefined}) as {items:import('../business/ports/security-audit.js').AuditLink[]};
        if(!Array.isArray(result.items)||result.items.some(item=>!ids.includes(item.bailian_request_id)||!item.account_id||!item.tenant_id||!item.evidence)||new Set(result.items.map(item=>item.bailian_request_id)).size!==result.items.length)throw new BusinessError(502,'invalid_audit_links','审计关联响应无效，未推进同步水位。');
        return result.items;
    }:undefined);
    const health=async()=>{
        available=!closed && await db.ping();
        if (available && process.env.BUSINESS_ADMIN_PREPROVISIONED_SCHEMA === '1') {
            try { await ensureTaxonomyReady(); } catch { available = false; }
        }
        if (available && cases) {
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
    const sync=reader?new UserSync(summaryStore,reader):undefined;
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
    const route=(input:Parameters<Parameters<typeof createAdminIngress>[2]>[0])=>{
            if(/^\/admin\/v1\/product\/content-provenance\/(?:inspect|verifications)(?:\/|$)/.test(input.path)){
                const result=contentVerificationsAdmin(contentVerifications,input);
                return auditDb?Promise.resolve(result).then(withLocalAuditSource):result;
            }
            if(contentProvenancePath.test(input.path)) return forwardAdmin(peer,input);
            if(riskReviewPath.test(input.path)) return riskReviewAdmin(riskReviews,input);
            if(securityAuditPath.test(input.path)){
                if(auditDb&&input.method!=='GET')throw new BusinessError(409,'local_audit_read_only','当前为脱敏演练数据集，接入设置与供应商同步请切回真实来源后操作。');
                const result=securityAuditAdmin(securityAudit,input);
                return auditDb?Promise.resolve(result).then(withLocalAuditSource):result;
            }
            if(taxonomyPath.test(input.path)) return ensureTaxonomyReady().then(() => taxonomyAdmin(taxonomy,input));
            if(promptPath.test(input.path)) return ensurePromptsReady().then(()=>promptsAdmin(prompts,input,delivery,callers));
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
        syncing=ensureReady().then(async()=>{await discovery?.tick();return sync.tick();}).catch(error=>console.error('User data sync failed',error instanceof Error?error.name:'unknown error'))
            .finally(()=>{syncing=undefined;});
    },5000):undefined;
    syncTimer?.unref();
    // Expired statistics are removed hourly (day values after 60 days, minute values after 7 days).
    let expiring:Promise<unknown>|undefined;
    const expiryTimer=cases?setInterval(()=>{
        if(expiring||closed) return;
        expiring=ensureReady().then(()=>ingestMetrics.expire()).catch(error=>console.error('Metric expiry failed',error instanceof Error?error.name:'unknown error'))
            .finally(()=>{expiring=undefined;});
    },3600000):undefined;
    expiryTimer?.unref();
    let auditSyncing:Promise<unknown>|undefined;
    const auditTimer=setInterval(()=>{
        if(auditDb||auditSyncing||closed)return;
        auditSyncing=ensureReady().then(()=>securityAudit.sync()).catch(error=>console.error('Security audit sync failed',error instanceof Error?error.name:'unknown error')).finally(()=>{auditSyncing=undefined;});
    },1000);
    auditTimer.unref();
    return {
        db, ready,
        upgradeSupport:support.upgrade,closeSupportSockets:support.close,
        health,
        caseListener(token:string) {
            if(!cases || token!==caseArchiveToken) throw Error('Business case archive is not configured');
            return caseListener(token,async event=>{await ensureReady();await cases.receive(event);},
                app=>{registerModeration(app,moderation,ensureReady);registerTaxonomy(app,taxonomy,async()=>{await ensureReady();await ensureTaxonomyReady();});registerUserSummaryIngest(app,userSummaries,ensureReady);registerIngestSettings(app,ingestSettings,ensureReady);
                    registerIngestMetrics(app,ingestMetrics,ensureReady);
                    if(workflows)registerCaseResults(app,workflows,ensureReady);});
        },
        async route(...args: Parameters<typeof ingress>) {
            await ensureReady();
            if(promptIntegrationPath.test(args[1].pathname)){await ensurePromptsReady();return promptIntegration(callers,args[0],args[1],args[3]);}
            return ingress(...args);
        },
        close: async () => { support.close(); closed = true; available = false; clearInterval(syncTimer); clearInterval(expiryTimer); clearInterval(auditTimer); await auditSyncing; await syncing; await expiring; await auditDb?.close(); return db.close(); },
    };
}
