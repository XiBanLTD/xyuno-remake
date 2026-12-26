import {CaseArchiveConflict} from '../shared/case-archive.js';
import {BusinessError} from '../shared/errors.js';
import {createHash} from 'node:crypto';
import {CaseDelivery,type CaseDeliveryOptions} from '../business/case-delivery/service.js';
import {archiveOperation} from '../data/case-delivery/context.js';
import {PgCaseDelivery} from '../data/case-delivery/repository.js';
import type {Database} from '../data/database.js';
import {caseHttp,type CasePeer} from '../infrastructure/case-delivery/http.js';
import {publicationViewPath,generatedResultsPath} from '../api/cases/archive-paths.js';

export function archiveRequestId(scope:string, actor: string|undefined, key:unknown) {
    if (!actor || typeof key!=='string') return;
    return createHash('sha256').update(JSON.stringify([scope,actor,key])).digest('hex');
}
export class ClientCaseDelivery {
    private readonly repository: PgCaseDelivery;
    private readonly delivery?: CaseDelivery;
    private timer?: NodeJS.Timeout;
    private active?: Promise<void>;
    private readonly exposureWrites=new Set<Promise<void>>();
    constructor(db:Database,peer?:CasePeer,options?:CaseDeliveryOptions) {
        this.repository=new PgCaseDelivery(db);
        if (peer) this.delivery=new CaseDelivery(this.repository,caseHttp(peer),options);
    }
    async start() {
        if (await this.repository.enabled() !== Boolean(this.delivery))
            throw Error('Client case archive peer does not match the migrated database setting');
        const delivery=this.delivery;
        if (!delivery) return;
        this.timer=setInterval(()=>{
            if (!this.active) this.active=delivery.resume()
                .catch(()=>console.error('Case archive delivery pending; retrying the same event'))
                .finally(()=>{this.active=undefined});
        },2000);
        this.timer.unref();
    }
    async request<T>(operation:()=>string|undefined, run:()=>Promise<T>) {
        if (!this.delivery) return run();
        const result=await archiveOperation.run(operation,run);
        const id=operation();
        if (id) {
            try { await this.delivery.confirm(id); }
            catch(error) {
                if (error instanceof CaseArchiveConflict)
                    throw new BusinessError(503,'case_archive_reconciliation_required','存档材料有冲突，原操作待核实。');
                throw error;
            }
        }
        return result;
    }
    observeExposure(path:string,body:unknown) {
        if(!this.delivery||!body||typeof body!=='object') return;
        const data=body as {publication?:{id?:unknown;revision?:unknown};items?:{id?:unknown}[]};
        const publication=publicationViewPath.test(path) &&
            typeof data.publication?.id==='string' && typeof data.publication.revision==='number'
            ? {id:data.publication.id,revision:data.publication.revision}:null;
        const ids=generatedResultsPath.test(path) && Array.isArray(data.items)
            ? data.items.flatMap(item=>typeof item?.id==='string'?[item.id]:[]) : [];
        if(!publication&&!ids.length) return;
        const write=this.repository.observeExposure(publication,ids)
            .catch(()=>console.error('Case exposure receipt could not be saved'))
            .finally(()=>this.exposureWrites.delete(write));
        this.exposureWrites.add(write);
    }
    async close() {
        clearInterval(this.timer);
        await this.active;
        await Promise.all(this.exposureWrites);
    }
}
