import type {InternalRegistrationRepository} from '../ports/internal-registration.js';
import type {DeviceSecrets} from '../ports/device-secrets.js';
import {ManagementFailure} from './errors.js';
export class InternalRegistrationService {
 constructor(private readonly repository:InternalRegistrationRepository,private readonly secrets:DeviceSecrets,private readonly newDeviceId:()=>string,private readonly now:()=>number=()=>Math.floor(Date.now()/1000)){}
 async provision(appId:string,subject:unknown){
  if(typeof subject!=='string'||!/^xyr_[a-f0-9]{64}$/.test(subject))throw new ManagementFailure('invalid','注册身份标识无效。');
  return this.repository.transaction(async db=>{
   const app=await db.app(appId);
   if(!app)throw new ManagementFailure('not_found','资源不存在或不属于当前代理商。');
   if(app.deleted_at)throw new ManagementFailure('not_found','应用不存在或已删除。');
   const plan=await db.plan(app.dealer_id);
   if(!plan)throw new ManagementFailure('not_found','代理商不存在。');
   if(plan.disabled||(plan.expires_at&&plan.expires_at<=this.now()))throw new ManagementFailure('forbidden','代理商权益已到期或被停用。');
   if(app.disabled)throw new ManagementFailure('conflict','注册应用已停用。');
   const existing=await db.existing(subject);
   if(existing){
    if(existing.app_id!==appId)throw new ManagementFailure('conflict','注册应用与已有分配不一致。');
    const device=await db.device(existing.device_id);
    if(!device)throw new ManagementFailure('not_found','资源不存在或不属于当前代理商。');
    if(device.deleted)throw new ManagementFailure('not_found','该 SK 已删除。');
    if(device.disabled||device.app_id!==appId)throw new ManagementFailure('forbidden','注册设备已停用或变更归属。');
    if(device.expires_at&&device.expires_at<=this.now())throw new ManagementFailure('forbidden','注册设备已过期。');
    const key=await db.key(device.id);
    if(!key?.ciphertext)throw new ManagementFailure('conflict','此旧 SK 缺少原文备份，原值未改变。设备使用原 SK 成功认证后会自动补存，此后可随时查看。');
    let secret:string;try{secret=this.secrets.decrypt(key.id,key.ciphertext,key.digest);}catch{throw new ManagementFailure('unavailable','SK 解密失败，请检查数据库对应的加密密钥备份。');}
    if(key.expires_at<=this.now())throw new ManagementFailure('forbidden','注册设备 SK 已过期。');
    return {issued_sk:secret,key_id:key.id,device_id:device.id,tenant_id:app.dealer_id,app_id:appId};
   }
   const deviceId=this.newDeviceId();
   await db.createDevice(deviceId,app.dealer_id,appId,'邮箱账号 '+subject.slice(4,16));
   const issued=this.secrets.issue();
   await db.createKey(deviceId,{id:issued.keyId,digest:issued.digest,ciphertext:issued.ciphertext,expires_at:this.now()+3650*86400});
   await db.register(subject,appId,deviceId);await db.audit(deviceId);
   return {issued_sk:issued.key,key_id:issued.keyId,device_id:deviceId,tenant_id:app.dealer_id,app_id:appId};
  });
 }
}
