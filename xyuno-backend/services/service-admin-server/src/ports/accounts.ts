export interface AccountPlan {owner_role:string;concurrency:number;concurrency_max:number;concurrency_editable:boolean;[key:string]:unknown}
export interface AccountTransaction {
 plan(id:string):Promise<AccountPlan|undefined>;
 create(id:string,name:string):Promise<void>;
 updatePlan(id:string,field:string,value:number):Promise<void>;
 disable(id:string,value:number):Promise<void>;
 issue(id:string,keyId:string,digest:string,expiry:number):Promise<void>;
 audit(actor:string,action:string,target:string):Promise<void>;
}
export interface ApplicationAccess { id: string; dealer_id: string; disabled: boolean }
export interface AccountsRepository {
 applicationAccess(appId: string, dealerId?: string): Promise<ApplicationAccess[]>;
 transaction<T>(run:(repository:AccountTransaction)=>Promise<T>):Promise<T>}
export interface AccountCredentials {hex(bytes:number):string;digest(value:string):string;now():number}
