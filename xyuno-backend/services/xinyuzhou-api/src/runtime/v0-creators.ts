import { TaxonomyService } from '../business/taxonomy/service.js';
import { PgTaxonomyRepository } from '../data/taxonomy/repository.js';
import { taxonomyPath, taxonomyAdmin } from '../api/taxonomy.js';
import type { PoolConfig } from 'pg';
import type { AdminRequest } from '../api/router.js';
import { Database } from '../data/database.js';
import { PgCaseStore } from '../data/cases/repository.js';
import { PgWorkflowStore } from '../data/cases/workflows.js';
import { assertV0Archive, initializeV0Archive } from '../data/cases/v0-source.js';
import { CaseService } from '../business/cases/service.js';
import { WorkflowService } from '../business/cases/workflows.js';
import { V0Reports } from '../business/cases/v0-reports.js';
import { V0Creators } from '../business/cases/v0-creators.js';
import { LegacyCreatorPeer } from '../infrastructure/v0/creator-peer.js';
import { workflowAdmin,isWorkflowPath } from '../api/cases/workflows.js';
import { BusinessError } from '../api/errors.js';
import { asHttpFailure } from '../api/failures.js';
/** One provisioned database and one authority: v1 sessions, archive and dispatcher never enter this composition. */
export function createV0Creators(config:{postgres:string|PoolConfig;targetId:string;origin:string;management:string;archiveMode?:'preprovisioned'}){
    const db=new Database(config.postgres,'public');
    const taxonomyRepository=new PgTaxonomyRepository(db);
    const taxonomy=new TaxonomyService(taxonomyRepository);
    let taxonomyReady:Promise<void>|undefined;
    const ensureTaxonomyReady=()=>taxonomyReady??=(config.archiveMode === 'preprovisioned' ? taxonomyRepository.assertReady() : taxonomyRepository.initialize()).catch(error=>{taxonomyReady=undefined;throw error;});
    const cases=new CaseService(new PgCaseStore(db),async()=>[]);
    const workflows=new WorkflowService(new PgWorkflowStore(db),async()=>[]);
    const ready=config.archiveMode==='preprovisioned'?Promise.all([assertV0Archive(db,config),ensureTaxonomyReady()]).then(()=>{}):initializeV0Archive(db,config);
    return {db,ready,close:()=>db.close(),async handle(input:Omit<AdminRequest,'actor'>){
        await ready;
        if(!input.operatorAuthorization?.startsWith('Bearer ')) throw new BusinessError(401,'unauthorized','请先登录旧管理目标。');
        const authority=new LegacyCreatorPeer(config.origin,config.management,input.operatorAuthorization);
        const actor=await authority.actor(),service=new V0Creators(config.targetId,cases,authority),reports=new V0Reports(config.targetId,cases,authority);
        const path=input.path.replace(/\/$/,'');
        try {
            if(taxonomyPath.test(path)){await ensureTaxonomyReady();return taxonomyAdmin(taxonomy,{...input,actor});}
            if(path==='/admin/v1/product/reviewers/directory'&&input.method==='GET') return {items:await authority.reviewers()};
            if(path==='/admin/v1/product/reviewers'&&input.method==='GET') return {items:(await authority.reviewers()).filter(p=>!p.disabled)};
            if(path.startsWith('/admin/v1/product/work-orders/workload') && input.url.searchParams.get('source') && !['creator','report'].includes(input.url.searchParams.get('source')!))
                throw new BusinessError(403,'legacy_source_unavailable','旧目标当前仅接入创作者与举报处理流程。');
            if(['/admin/v1/product/creators/sync','/admin/v1/product/reports/sync'].includes(path)&&input.method==='POST'){
                const body=input.body as {id?:unknown};
                if(body?.id!==undefined&&typeof body.id!=='string') throw new BusinessError(400,'invalid_id','申请编号无效。');
                return (path.includes('/reports/')?reports:service).sync(actor,body?.id as string|undefined);
            }
            if(!isWorkflowPath(path)) throw new BusinessError(404,'not_found','旧工单入口不存在。');
            if(path==='/admin/v1/product/workflows'&&input.method==='POST'&&
                (!['creator','report'].includes((input.body as any)?.domain)||(input.body as any)?.domain!==(input.body as any)?.source))
                throw new BusinessError(400,'invalid_domain','旧目标当前仅接入创作者与举报处理流程。');
            // A failed authority sync fails the queue read; stale pending data cannot appear current.
            await service.sync(actor);await reports.sync(actor);
            let body=input.body;
            if(input.method==='POST'&&path.startsWith('/admin/v1/product/workflows')){
                const actions=(body as any)?.config?.actions;
                if(Array.isArray(actions)&&actions.some((a:unknown)=>!['approve','none','hide','suspend'].includes(String(a))))
                    throw new BusinessError(400,'invalid_action','旧举报仅支持不处罚、下架或停用账号。');
            }
            // Superadmin's explicit old tenant is its own root authority, never a v1 mapping.
            if(path==='/admin/v1/product/workflows'&&input.method==='POST'&&!(body as any)?.tenant_id)
                body={...(body as object),tenant_id:actor.tenant_id??actor.id};
            const request={...input,body,actor};
            let result:unknown=await workflowAdmin(workflows,cases,undefined,request,service.directory,undefined,
                {...service.dispatch(actor,{actor,method:input.method,path:input.path,body,requestId:input.requestId}),
                    execute:o=>(o.domain==='report'?reports:service).dispatch(actor,{actor,method:input.method,path:input.path,body,requestId:input.requestId}).execute(o),
                    lookup:o=>(o.domain==='report'?reports:service).dispatch(actor,{actor,method:input.method,path:input.path,body,requestId:input.requestId}).lookup(o)});
            if(path==='/admin/v1/product/workflows'&&input.method==='GET') result={...(result as object),create_tenant_id:actor.tenant_id??actor.id};
            if(input.method!=='GET'){await service.sync(actor);await reports.sync(actor);}
            return result;
        }catch(error){throw asHttpFailure(error);}
    }};
}
