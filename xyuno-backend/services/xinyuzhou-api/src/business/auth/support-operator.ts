import { createHash } from 'node:crypto';
import { requireValue } from '../rules.js';
import type { SupportOperatorStore } from '../ports/support-operator.js';
export type { SupportOperatorStore } from '../ports/support-operator.js';
export class SupportOperatorAuthorization {
    constructor(private readonly store:SupportOperatorStore){}
    async authenticate(token:string){
        requireValue(/^mk-ops-[a-f0-9]{64}$/.test(token),'unauthorized','运营口令无效。','unauthorized');
        const actor=await this.store.find(createHash('sha256').update(token).digest('hex'));
        requireValue(actor && actor.tenant_id,'unauthorized','运营口令已失效。','unauthorized');
        return {...actor!,role:'admin',access:'review_tickets'};
    }
}
