import { PgWorkflowStore } from '../data/cases/workflows.js';
import { WorkflowService } from '../business/cases/workflows.js';
import { supportReviewAdmin, supportReviewPath } from '../api/cases/support.js';
import { creditApplication, creditApplicationPath } from '../api/cases/credit-grants.js';
import { workflowAdmin,isWorkflowPath } from '../api/cases/workflows.js';
import { reviewerDirectory } from '../infrastructure/auth/workflow-reviewers.js';
import { PgCaseStore } from '../data/cases/repository.js';
import { CaseService } from '../business/cases/service.js';
import { caseAdmin } from '../api/cases/admin.js';
import { caseEnrichmentPeer } from '../api/cases/enrichment.js';
import { caseListener } from '../api/cases/archive-listener.js';
import { assertCaseSchema } from '../data/cases/migrations.js';
import type { PoolConfig } from 'pg';
import { createAdminIngress } from '../api/router.js';
import { BusinessError } from '../api/errors.js';
import { forwardAdmin, type AdminPeer } from '../api/review-http.js';
import { Database } from '../data/database.js';
import { createAdminAuthorization } from './admin-authorization.js';

export function createBusinessAdmin(
    postgres: string | PoolConfig, management: string, peer: AdminPeer | undefined,
    registrationAppId: string | undefined, caseArchiveToken?:string,
) {
    const db = new Database(postgres, 'public');
    let available = false;
    let closed = false;
    const cases=caseArchiveToken?new CaseService(new PgCaseStore(db),caseEnrichmentPeer(peer)):undefined;
    const workflows=cases?new WorkflowService(new PgWorkflowStore(db),caseEnrichmentPeer(peer)):undefined;
    const health=async()=>{
        available=!closed && await db.ping();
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
    const ingress = createAdminIngress(createAdminAuthorization(management), registrationAppId,
        input => {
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
        });
    return {
        db, ready,
        health,
        caseListener(token:string) {
            if(!cases || token!==caseArchiveToken) throw Error('Business case archive is not configured');
            return caseListener(token,async event=>{await ensureReady();await cases.receive(event);});
        },
        async route(...args: Parameters<typeof ingress>) {
            await ensureReady();
            return ingress(...args);
        },
        close: () => { closed = true; available = false; return db.close(); },
    };
}
