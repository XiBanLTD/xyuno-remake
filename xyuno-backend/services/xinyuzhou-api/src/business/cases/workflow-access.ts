import type { Scope } from '../ports/case-archive.js';
type Actor=Scope & { permissions?:unknown;capabilities?:unknown };
const grant=(actor:Actor,name:string)=>[actor.permissions,actor.capabilities].some(value=>Array.isArray(value)&&value.includes(name));
export const managesWorkflows=(actor:Actor)=>['superadmin','dealer'].includes(actor.role)||grant(actor,'product.workflow.manage');
export const maySuspendAccounts=(actor:Actor)=>['superadmin','dealer'].includes(actor.role)||grant(actor,'product.account.suspend');
