import { V0Publications } from '../business/cases/v0-publications.js';
import { TaxonomyService } from '../business/taxonomy/service.js';
import { PgTaxonomyRepository } from '../data/taxonomy/repository.js';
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
import { v0CreatorSegments } from '../api/cases/v0-creator-routes.js';
import { runSegments } from '../api/route-table.js';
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
        const sync=async()=>{if(actor.access!=='review_tickets'){await service.sync(actor);await reports.sync(actor);}await publications.sync(actor);};
        const path=input.path.replace(/\/$/,'');
        try {
            return await runSegments(v0CreatorSegments,{input,path,actor,authority,service,reports,publications,workflows,cases,taxonomy,ensureTaxonomyReady,sync});
        }catch(error){throw asHttpFailure(error);}
    }};
}
