import {CaseArchiveConflict} from '../shared/case-archive.js';
import {BusinessError} from '../shared/errors.js';
import {createHash} from 'node:crypto';
import {CaseDelivery} from '../business/case-delivery/service.js';
import {archiveOperation} from '../data/case-delivery/context.js';
import {PgCaseDelivery} from '../data/case-delivery/repository.js';
import type {Database} from '../data/database.js';
import {caseHttp,type CasePeer} from '../infrastructure/case-delivery/http.js';

export function archiveRequestId(scope:string, actor: string|undefined, key:unknown) {
    if (!actor || typeof key!=='string') return;
    return createHash('sha256').update(JSON.stringify([scope,actor,key])).digest('hex');
}
export class ClientCaseDelivery {
    private readonly repository: PgCaseDelivery;
    private readonly delivery?: CaseDelivery;
    private timer?: NodeJS.Timeout;
    private active?: Promise<void>;
    constructor(db:Database,peer?:CasePeer) {
        this.repository=new PgCaseDelivery(db);
        if (peer) this.delivery=new CaseDelivery(this.repository,caseHttp(peer));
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
    async close() {
        clearInterval(this.timer);
        await this.active;
    }
}
