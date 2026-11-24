export interface RegistrationApp {id:string;dealer_id:string;disabled:number;deleted_at:number;}
export interface RegistrationDevice {id:string;dealer_id:string;app_id:string;disabled:number;expires_at:number;deleted:boolean;}
export interface RegistrationKey {id:string;digest:string;ciphertext:Uint8Array|null;expires_at:number;}
export interface RotationInput {subject:string;device_id:string;tenant_id:string;key_id:string;operation_id:string;}
export interface AccountSkReceipt {
 account_id:string; tenant_id:string; operation_id:string; actor_id:string; action:'issue'|'reset';
 subject:string|null; app_id:string; device_id:string; old_key_id:string|null; new_key_id:string;
}
export interface RegistrationStore {
 applications(tenant:string):Promise<{id:string;name:string}[]>;
 accountSkReceipt(account:string,tenant:string,operation:string):Promise<AccountSkReceipt|undefined>;
 accountSkIssue(account:string,tenant:string):Promise<boolean>;
 recordAccountSk(receipt:AccountSkReceipt):Promise<void>;
 rotation(subject:string,operationId:string):Promise<{app_id:string;tenant_id:string;device_id:string;old_key_id:string;new_key_id:string}|undefined>;
 saveRotation(appId:string,input:RotationInput,newKeyId:string):Promise<void>;
 app(id:string):Promise<RegistrationApp|undefined>;
 plan(id:string):Promise<{disabled:number;expires_at:number}|undefined>;
 existing(subject:string):Promise<{app_id:string;device_id:string}|undefined>;
 device(id:string):Promise<RegistrationDevice|undefined>;
 key(deviceId:string):Promise<RegistrationKey|undefined>;
 createDevice(id:string,dealer:string,app:string,name:string):Promise<void>;
 createKey(device:string,key:RegistrationKey):Promise<void>;
 register(subject:string,app:string,device:string):Promise<void>;
 audit(device:string):Promise<void>;
}
export interface InternalRegistrationRepository {transaction<T>(work:(store:RegistrationStore)=>Promise<T>):Promise<T>;}
