export interface RegistrationApp {id:string;dealer_id:string;disabled:number;deleted_at:number;}
export interface RegistrationDevice {id:string;app_id:string;disabled:number;expires_at:number;deleted:boolean;}
export interface RegistrationKey {id:string;digest:string;ciphertext:Uint8Array|null;expires_at:number;}
export interface RegistrationStore {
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
