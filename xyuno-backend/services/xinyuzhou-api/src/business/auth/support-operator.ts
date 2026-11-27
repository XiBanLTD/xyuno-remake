import { createHash } from 'node:crypto';
import { requireValue } from '../rules.js';
export interface SupportOperatorStore { find(digest:string):Promise<{id:string;tenant_id:string}|undefined> }
export class SupportOperatorAuthorization {
    constructor(private readonly store:SupportOperatorStore){}
    async authenticate(token:string){
        requireValue(/^mk-ops-[a-f0-9]{64}$/.test(token),'unauthorized','运营口令无效。','unauthorized');
        const actor=await this.store.find(createHash('sha256').update(token).digest('hex'));
        requireValue(actor && actor.tenant_id,'unauthorized','运营口令已失效。','unauthorized');
        return {...actor!,role:'admin',access:'review_tickets'};
    }
}
