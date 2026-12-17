import type { Database } from '../database.js';
import type { SupportOperatorStore } from '../../business/ports/support-operator.js';
export class PgSupportOperatorStore implements SupportOperatorStore {
    constructor(private readonly db:Database){}
    async find(digest:string){
        const exists=(await this.db.query<{present:boolean}>("SELECT to_regclass('review_ticket_operators') IS NOT NULL present")).rows[0].present;
        if(!exists)return undefined;
        return (await this.db.query<{id:string;tenant_id:string}>('SELECT id,tenant_id FROM review_ticket_operators WHERE digest=$1 AND NOT disabled AND expires_at>now()',[digest])).rows[0];
    }
}
