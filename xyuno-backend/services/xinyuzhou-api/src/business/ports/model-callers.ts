export interface ModelCaller {id:string;name:string;prompt_ids:string[];enabled:boolean;revision:number;token_hash:string;updated_at:string}
export type PublicModelCaller=Omit<ModelCaller,'token_hash'>&{has_credential:boolean};
export interface CallerOperation {fingerprint:string;result:PublicModelCaller}
export interface ModelCallerStore {
    list():Promise<ModelCaller[]>;
    get(id:string):Promise<ModelCaller|undefined>;
    token(hash:string):Promise<ModelCaller|undefined>;
    save(caller:ModelCaller):Promise<void>;
    operation(actor:string,key:string):Promise<CallerOperation|undefined>;
    saveOperation(actor:string,key:string,value:CallerOperation):Promise<void>;
}
export interface ModelCallerRepository {initialize():Promise<void>;transaction<T>(run:(store:ModelCallerStore)=>Promise<T>,readOnly?:boolean):Promise<T>}
