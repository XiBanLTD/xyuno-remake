import { BusinessError } from '../../business/rules.js';
import type { AccountSkPlatform, ManagedSkDelivery, ManagedSkInput, ManagedSkIntent } from '../../business/ports/managed-account-sk.js';
import { privateText } from './email-config.js';

export function accountSkPlatform(origin:string, tokenFile:string, request:typeof fetch=fetch):AccountSkPlatform {
    const url=new URL(origin);
    if(url.origin!==origin || url.protocol!=='http:' || !['127.0.0.1','localhost','[::1]'].includes(url.hostname))
        throw new Error('Account SK management requires a loopback origin');
    const token=privateText(tokenFile).split(/\r?\n/)[0];
    if(token.length<32||token.length>256) throw new Error('Invalid account SK management token');
    const unavailable=(write:boolean)=>new BusinessError('unavailable',write?'sk_operation_pending':'sk_service_unavailable',
        write?'密钥操作结果尚未确认，请使用原操作编号核实。':'暂时无法核实平台密钥状态。');
    async function call(input:ManagedSkInput) {
        const write=input.action==='issue'||input.action==='reset';
        let res:Response,body;
        try { res=await request(origin+'/api/internal/account-sk',{method:'POST',redirect:'error', signal:AbortSignal.timeout(12000),
            headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(input)});
            body=await res.json();
        } catch { throw unavailable(write); }
        if(res.ok) return body;
        if(input.action==='receipt' && res.status===404 && body?.error?.message==='尚未找到该操作的回执。') return null;
        if(input.action==='receipt' && res.status===409) throw new BusinessError('conflict','sk_operation_superseded','原操作的密钥已失效。');
        if(input.action==='receipt') throw unavailable(false);
        if([400,403,404,409].includes(res.status)) throw new BusinessError(res.status===403?'forbidden':'conflict',
            write?'sk_operation_rejected':'sk_binding_unavailable','平台未允许该设备或应用的密钥操作。');
        throw unavailable(write);
    }
    function delivery(r:ManagedSkDelivery|null) {
        if(!r || ![r.app_id,r.tenant_id,r.device_id,r.key_id,r.issued_sk].every(v=>typeof v==='string'&&v)) throw unavailable(true);
        return {app_id:r.app_id,tenant_id:r.tenant_id,device_id:r.device_id,key_id:r.key_id,issued_sk:r.issued_sk};
    }
    return {
        async inspect(account) {
            const data=await call({action:'inspect',account_id:account.id,tenant_id:account.tenant_id,device_id:account.upstream_user_id});
            if(!data || !Array.isArray(data.applications) || data.applications.some((a:{id?:unknown;name?:unknown})=>!a||typeof a.id!=='string'||typeof a.name!=='string'))
                throw unavailable(false);
            const b=data.binding;
            if(b!==null && (!b||![b.device_id,b.app_id,b.key_id].every(v=>typeof v==='string'&&v))) throw unavailable(false);
            return {applications:data.applications.map((a:{id:string;name:string})=>({id:a.id,name:a.name})),
                binding:b?{device_id:b.device_id,app_id:b.app_id,key_id:b.key_id}:null};
        },
        async apply(i:ManagedSkIntent) {
            // Fields in the service-to-service contract are action-specific.
            const shared={actor_id:i.actor_id,account_id:i.account_id,tenant_id:i.tenant_id,app_id:i.app_id,subject:i.subject,operation_id:i.operation_id};
            const command=i.action==='issue'?{action:i.action,...shared}:{action:i.action,...shared,device_id:i.device_id,key_id:i.key_id};
            return delivery(await call(command));
        },
        async receipt(i:ManagedSkIntent) {
            const r=await call({action:'receipt',account_id:i.account_id,tenant_id:i.tenant_id,operation_id:i.operation_id,actor_id:i.actor_id});
            return r===null?null:delivery(r);
        }
    };
}
