import {randomBytes,createHash} from 'node:crypto';
import type {AccountCredentials} from '../ports/accounts.js';
export class AccountsCredentials implements AccountCredentials {
 hex(bytes:number){return randomBytes(bytes).toString('hex');}
 digest(value:string){return createHash('sha256').update(value).digest('hex');}
 now(){return Math.floor(Date.now()/1000);}
}
