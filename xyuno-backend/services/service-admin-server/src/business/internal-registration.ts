import type {InternalRegistrationRepository,RegistrationStore,RegistrationKey,RotationInput} from '../ports/internal-registration.js';
import type {DeviceSecrets} from '../ports/device-secrets.js';
import {ManagementFailure} from './errors.js';
export class InternalRegistrationService {
 constructor(private readonly repository:InternalRegistrationRepository,private readonly secrets:DeviceSecrets,private readonly newDeviceId:()=>string,private readonly now:()=>number=()=>Math.floor(Date.now()/1000)){}
 async provision(appId:string,subject:unknown){
  if(typeof subject!=='string'||!/^xyr_[a-f0-9]{64}$/.test(subject))throw new ManagementFailure('invalid','注册身份标识无效。');
  return this.repository.transaction(async db=>{
   const app=await this.activeApplication(db,appId);
   const existing=await db.existing(subject);
   if(existing){
    const {device,key}=await this.boundDevice(db,appId,existing);
    const credential=this.originalSecret(key);
    return {...credential,device_id:device.id,tenant_id:app.dealer_id,app_id:appId};
   }
   const deviceId=this.newDeviceId();
   await db.createDevice(deviceId,app.dealer_id,appId,'邮箱账号 '+subject.slice(4,16));
   const issued=this.secrets.issue();
   await db.createKey(deviceId,{id:issued.keyId,digest:issued.digest,ciphertext:issued.ciphertext,expires_at:this.now()+3650*86400});
   await db.register(subject,appId,deviceId);await db.audit(deviceId);
   return {issued_sk:issued.key,key_id:issued.keyId,device_id:deviceId,tenant_id:app.dealer_id,app_id:appId};
  });
 }
 private async activeApplication(db:RegistrationStore,appId:string){
   const app=await db.app(appId);
   if(!app)throw new ManagementFailure('not_found','资源不存在或不属于当前代理商。');
   if(app.deleted_at)throw new ManagementFailure('not_found','应用不存在或已删除。');
   const plan=await db.plan(app.dealer_id);
   if(!plan)throw new ManagementFailure('not_found','代理商不存在。');
   if(plan.disabled||(plan.expires_at&&plan.expires_at<=this.now()))throw new ManagementFailure('forbidden','代理商权益已到期或被停用。');
   if(app.disabled)throw new ManagementFailure('conflict','注册应用已停用。');
   return app;
 }
 private async boundDevice(db:RegistrationStore,appId:string,existing:{app_id:string;device_id:string}){
    if(existing.app_id!==appId)throw new ManagementFailure('conflict','注册应用与已有分配不一致。');
    const device=await db.device(existing.device_id);
    if(!device)throw new ManagementFailure('not_found','资源不存在或不属于当前代理商。');
    if(device.deleted)throw new ManagementFailure('not_found','该 SK 已删除。');
    if(device.disabled||device.app_id!==appId)throw new ManagementFailure('forbidden','注册设备已停用或变更归属。');
    if(device.expires_at&&device.expires_at<=this.now())throw new ManagementFailure('forbidden','注册设备已过期。');
    const key=await db.key(device.id);
    return {device,key};
 }
 private originalSecret(key:RegistrationKey|undefined){
    if(!key?.ciphertext)throw new ManagementFailure('conflict','此旧 SK 缺少原文备份，原值未改变。设备使用原 SK 成功认证后会自动补存，此后可随时查看。');
    let secret:string;try{secret=this.secrets.decrypt(key.id,key.ciphertext,key.digest);}catch{throw new ManagementFailure('unavailable','SK 解密失败，请检查数据库对应的加密密钥备份。');}
    if(key.expires_at<=this.now())throw new ManagementFailure('forbidden','注册设备 SK 已过期。');
    return {issued_sk:secret,key_id:key.id};
 }
 async rotate(appId:string,body:Record<string,unknown>){
  const {subject,device_id,tenant_id,key_id,operation_id}=body;
  if(typeof subject!=='string'||!/^xyr_[a-f0-9]{64}$/.test(subject)||
     typeof operation_id!=='string'||!/^[a-zA-Z0-9_.:-]{8,160}$/.test(operation_id)||
     typeof device_id!=='string'||!device_id||typeof tenant_id!=='string'||!tenant_id||typeof key_id!=='string'||!key_id)
   throw new ManagementFailure('invalid','注册凭据轮换参数无效。');
  const input:RotationInput={subject,device_id,tenant_id,key_id,operation_id};
  return this.repository.transaction(async db=>{
   const app=await this.activeApplication(db,appId), registration=await db.existing(subject);
   if(!registration||registration.device_id!==device_id||app.dealer_id!==tenant_id)
    throw new ManagementFailure('forbidden','注册账号与设备归属不一致。');
   const {device,key}=await this.boundDevice(db,appId,registration);
   if(device.dealer_id!==tenant_id)throw new ManagementFailure('forbidden','注册设备归属已变更。');
   if(!key||key.expires_at<=this.now())throw new ManagementFailure('forbidden','注册设备 SK 已失效。');
   const receipt=await db.rotation(subject,operation_id);
   if(receipt){
    if(receipt.app_id!==appId||receipt.tenant_id!==tenant_id||receipt.device_id!==device_id||receipt.old_key_id!==key_id||receipt.new_key_id!==key.id)
     throw new ManagementFailure('conflict','该轮换操作与当前有效凭据不一致。');
    return {app_id:appId,tenant_id,device_id,...this.originalSecret(key)};
   }
   if(key.id!==key_id)throw new ManagementFailure('conflict','原 SK 已发生变化，请核实先前的轮换结果。');
   const issued=this.secrets.issue();
   await db.createKey(device_id,{id:issued.keyId,digest:issued.digest,ciphertext:issued.ciphertext,expires_at:key.expires_at});
   await db.saveRotation(appId,input,issued.keyId);
   return {app_id:appId,tenant_id,device_id,key_id:issued.keyId,issued_sk:issued.key};
  });
 }
}
