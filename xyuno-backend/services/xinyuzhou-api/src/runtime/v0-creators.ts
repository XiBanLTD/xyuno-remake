import { V0Publications } from '../business/cases/v0-publications.js';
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
    const workflowStore=new PgWorkflowStore(db);
    const ready=config.archiveMode==='preprovisioned'?Promise.all([assertV0Archive(db,config),ensureTaxonomyReady()]).then(()=>{}):initializeV0Archive(db,config);
    return {db,ready,close:()=>db.close(),async handle(input:Omit<AdminRequest,'actor'>){
        await ready;
        if(!input.operatorAuthorization?.startsWith('Bearer ')) throw new BusinessError(401,'unauthorized','请先登录旧管理目标。');
        const authority=new LegacyCreatorPeer(config.origin,config.management,input.operatorAuthorization);
        const actor=await authority.actor({allowPublication:true}),service=new V0Creators(config.targetId,cases,authority),reports=new V0Reports(config.targetId,cases,authority),publications=new V0Publications(config.targetId,cases,authority);
        const workflows=new WorkflowService(workflowStore,(scope,domain,ids)=>domain==='review'?publications.enrich(scope,ids):Promise.resolve([]));
        const restricted=actor.access==='review_tickets';
        const sync=async()=>{if(!restricted){await service.sync(actor);await reports.sync(actor);}await publications.sync(actor);};
        const path=input.path.replace(/\/$/,'');
        try {
            if(restricted){
                if(path==='/admin/v1/product/work-orders'&&input.method==='GET') input.url.searchParams.set('source','publication');
                else if(!['/admin/v1/product/reviews/sync','/admin/v1/product/review-links'].includes(path)){
                    const order=/^\/admin\/v1\/product\/work-orders\/([\da-f-]{36})(?:\/(claim|check|decide|reconcile|receipt))?$/.exec(path);
                    if(!order) throw new BusinessError(403,'legacy_permission_denied','此运营身份仅可处理作品审核工单。');
                    const detail=await workflows.detail(order[1],actor);
                    if(detail.domain!=='review'||detail.source!=='publication') throw new BusinessError(403,'legacy_permission_denied','此运营身份仅可处理作品审核工单。');
                }
            }
            if(taxonomyPath.test(path)){await ensureTaxonomyReady();return taxonomyAdmin(taxonomy,{...input,actor});}
            if(path==='/admin/v1/product/reviewers/directory'&&input.method==='GET') return {items:await authority.reviewers()};
            if(path==='/admin/v1/product/reviewers'&&input.method==='GET') return {items:(await authority.reviewers()).filter(p=>!p.disabled)};
            if(path.startsWith('/admin/v1/product/work-orders/workload') && input.url.searchParams.get('source') && !['creator','report','publication'].includes(input.url.searchParams.get('source')!))
                throw new BusinessError(403,'legacy_source_unavailable','旧目标当前仅接入作品审核、创作者与举报处理流程。');
            if(['/admin/v1/product/creators/sync','/admin/v1/product/reports/sync','/admin/v1/product/reviews/sync'].includes(path)&&input.method==='POST'){
                const body=input.body as {id?:unknown};
                if(body?.id!==undefined&&typeof body.id!=='string') throw new BusinessError(400,'invalid_id','申请编号无效。');
                return (path.includes('/reports/')?reports:path.includes('/reviews/')?publications:service).sync(actor,body?.id as string|undefined);
            }
            if(path==='/admin/v1/product/review-links'&&input.method==='GET'){
                await publications.sync(actor);
                const ids=(input.url.searchParams.get('ids')??'').split(',').filter(Boolean);
                if(ids.length>100) throw new BusinessError(400,'invalid_ids','单次最多查询100个审核链接。');
                return {items:await publications.links(actor,ids)};
            }
            const receipt=/^\/admin\/v1\/product\/work-orders\/([\da-f-]{36})\/receipt$/.exec(path);
            if(receipt&&input.method==='POST'){
                return workflows.lookupOrderReceipt({actor,query:{},body:input.body,key:input.requestId,path},receipt[1],{
                    ...service.dispatch(actor,{actor,method:input.method,path,body:input.body,requestId:input.requestId}),
                    lookup:async o=>{
                        const found=await (o.domain==='report'?reports:o.domain==='review'?publications:service)
                            .dispatch(actor,{actor,method:input.method,path,body:input.body,requestId:input.requestId}).lookup(o);
                        if(found.found) await cases.confirmWorkflowReceipt(o.command!.actor,o.command!.path,o.command!.key,o.command!.body,found.result);
                        return found;
                    },
                });
            }
            if(!isWorkflowPath(path)) throw new BusinessError(404,'not_found','旧工单入口不存在。');
            const workflowInput = input.body as {domain?:string;source?:unknown;tenant_id?:unknown;config?:{actions?:unknown}} | null | undefined;
            const domain = workflowInput?.domain;
            const source = workflowInput?.source;
            if(path==='/admin/v1/product/workflows'&&input.method==='POST'&&
                (!domain||!['creator','report','review'].includes(domain)||(domain==='review'?source!=='publication':domain!==source)))
                throw new BusinessError(400,'invalid_domain','旧目标当前仅接入作品审核、创作者与举报处理流程。');
            // A failed authority sync fails the queue read; stale pending data cannot appear current.
            await sync();
            let body=input.body;
            if(input.method==='POST'&&path.startsWith('/admin/v1/product/workflows')){
                const actions=workflowInput?.config?.actions;
                if(Array.isArray(actions)&&actions.some((a:unknown)=>!['approve','publish','none','hide','suspend'].includes(String(a))))
                    throw new BusinessError(400,'invalid_action','旧举报仅支持不处罚、下架或停用账号。');
            }
            // Superadmin's explicit old tenant is its own root authority, never a v1 mapping.
            if(path==='/admin/v1/product/workflows'&&input.method==='POST'&&!workflowInput?.tenant_id)
                body={...(body as object),tenant_id:actor.tenant_id??actor.id};
            const request={...input,body,actor};
            let result:unknown=await workflowAdmin(workflows,cases,undefined,request,(tenant,ids,source)=>(source==='publication'?publications:service).directory(tenant,ids),undefined,
                {...service.dispatch(actor,{actor,method:input.method,path:input.path,body,requestId:input.requestId}),
                    execute:o=>(o.domain==='report'?reports:o.domain==='review'?publications:service).dispatch(actor,{actor,method:input.method,path:input.path,body,requestId:input.requestId}).execute(o),
                    lookup:o=>(o.domain==='report'?reports:o.domain==='review'?publications:service).dispatch(actor,{actor,method:input.method,path:input.path,body,requestId:input.requestId}).lookup(o)});
            if(path==='/admin/v1/product/workflows'&&input.method==='GET') result={...(result as object),create_tenant_id:actor.tenant_id??actor.id};
            if(input.method!=='GET'){await sync();}
            return result;
        }catch(error){throw asHttpFailure(error);}
    }};
}
