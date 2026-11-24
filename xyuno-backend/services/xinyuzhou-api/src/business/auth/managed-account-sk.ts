import { createHmac } from 'node:crypto';
import { BusinessError, fields, requireValue } from '../rules.js';
import type { EmailCredential, EmailRepository, EmailUnit } from '../ports/email.js';
import type { AccountSkPlatform, ManagedSkAccount, ManagedSkDelivery, ManagedSkIntent } from '../ports/managed-account-sk.js';
import { digest } from './identity.js';

type Actor = { id:string; role:string; tenant_id?:unknown; permissions?:unknown; capabilities?:unknown };
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function scope(actor:Actor) {
    if (actor.role === 'superadmin') return null;
    requireValue(typeof actor.tenant_id === 'string' && actor.tenant_id &&
        (actor.role === 'dealer' || actor.role === 'admin' && [actor.permissions,actor.capabilities].some(
            v=>Array.isArray(v) && v.includes('product.account.sk.manage'))), 'permission_denied','无权管理客户设备密钥。','forbidden');
    return actor.tenant_id;
}

export class ManagedAccountSk {
    constructor(private readonly unit:EmailUnit, private readonly credential:EmailCredential, private readonly platform:AccountSkPlatform) {}
    private async account(db:EmailRepository, accountId:string, tenant:string|null, lock=false) {
        const account=await db.skAccount(accountId,lock);
        requireValue(account && (!tenant || account.tenant_id===tenant),'not_found','账号不存在或无权访问。','missing');
        return account;
    }
    private async inspect(account:ManagedSkAccount) {
        const data=await this.platform.inspect(account);
        requireValue(data.binding?.device_id === (account.upstream_user_id ?? undefined),
            'sk_binding_changed','无法确认当前设备归属。','conflict');
        return data;
    }
    async read(actor:Actor,accountId:string) {
        const account=await this.account(this.unit.repository,accountId,scope(actor));
        const [data,pending,self]=await Promise.all([this.inspect(account),this.unit.repository.skIntent(accountId),this.unit.repository.rotation(accountId)]);
        const eligible=account.product_status==='active' && !pending && !self;
        const reason=account.product_status!=='active'?'账号未启用。':self?'用户正在更新设备密钥。':
            pending && pending.actor_id!==actor.id?'其他管理员有待确认的密钥操作。':undefined;
        return {account_id:accountId,tenant_id:account.tenant_id,state:data.binding?'bound':'unbound',
            app_id:data.binding?.app_id??null,device_id:data.binding?.device_id??null,key_id:data.binding?.key_id??null,
            applications:data.applications,can_issue:eligible && !data.binding && data.applications.length>0,can_reset:eligible && !!data.binding,reason,
            pending:pending?.actor_id===actor.id?{action:pending.action,app_id:pending.app_id,operation_id:pending.operation_id}:null};
    }
    async change(actor:Actor,accountId:string,body:unknown,requestId:unknown) {
        const tenant=scope(actor);
        requireValue(typeof requestId==='string' && uuid.test(requestId),'invalid_operation_id','请提供有效的操作编号。');
        fields(body,['action','app_id']);
        const action=body.action, appId=body.app_id;
        requireValue(action==='issue'||action==='reset','invalid_action','请选择下发或重置密钥。');
        if(action==='issue') requireValue(typeof appId==='string' && appId.length>0 && appId.length<=180,'invalid_app','请选择所属应用。');
        else requireValue(appId===undefined,'invalid_app','重置密钥不能更换应用。');
        const op=requestId.toLowerCase();
        await this.unit.transaction(async db=>{
            const account=await this.account(db,accountId,tenant,true);
            requireValue(account.product_status==='active','account_unavailable','仅可为正常账号管理密钥。','forbidden');
            const old=await db.skIntent(accountId,op);
            if(old) {
                requireValue(old.actor_id===actor.id && old.action===action && (action==='reset'||old.app_id===appId),'idempotency_conflict','原操作编号已用于其他请求。','conflict');
                requireValue(old.state!=='rejected','sk_operation_superseded','原操作已失效，请刷新账号状态。','conflict');
                return;
            }
            requireValue(!await db.skIntent(accountId) && !await db.rotation(accountId),'sk_operation_pending','已有密钥操作待核实。','conflict');
            const data=await this.inspect(account);
            requireValue(action==='issue'?!data.binding:!!data.binding,'sk_binding_changed','当前绑定状态已变化，请刷新。','conflict');
            if(action==='issue') requireValue(data.applications.some(app=>app.id===appId),'invalid_app','应用不可用或不属于此账号的租户。','forbidden');
            const subject=account.allocation_subject || (action==='issue' ?
                'xyr_'+createHmac('sha256',this.credential.token).update(JSON.stringify(['account-sk',account.id])).digest('hex') : null);
            requireValue(!account.has_email||subject,'sk_binding_changed','无法确认邮箱注册绑定。','conflict');
            const intent:ManagedSkIntent={account_id:account.id,operation_id:op,actor_id:actor.id,action,tenant_id:account.tenant_id,
                app_id:action==='issue'?appId as string:data.binding!.app_id,device_id:account.upstream_user_id,key_id:data.binding?.key_id??null,subject,state:'pending'};
            await db.saveSkIntent(intent);
        });
        const outcome=await this.unit.transaction(async db=>{
            const account=await this.account(db,accountId,tenant,true);
            requireValue(account.product_status==='active','account_unavailable','账号已停用，无法交付密钥。','forbidden');
            const intent=await db.skIntent(accountId,op);
            requireValue(intent && intent.state!=='rejected','sk_operation_superseded','原操作已失效。','conflict');
            if(intent.state==='completed') {
                const delivery=await this.platform.receipt(intent);
                requireValue(delivery,'sk_operation_superseded','原操作已失效，无法再次交付。','conflict');
                this.verify(intent,delivery);
                requireValue(account.upstream_user_id===delivery.device_id && account.tenant_id===delivery.tenant_id,'sk_binding_changed','账号绑定已变更。','conflict');
                return {value:{account_id:accountId,...delivery}};
            }
            let result:ManagedSkDelivery;
            try { result=await this.platform.apply(intent); }
            catch(error) {
                if(!(error instanceof BusinessError && error.code==='sk_operation_rejected')) throw error;
                // A previous attempt might already have committed. Confirm against
                // the original receipt before declaring its intent rejected.
                let prior:ManagedSkDelivery|null;
                try { prior=await this.platform.receipt(intent); }
                catch(receiptError) {
                    if(!(receiptError instanceof BusinessError && receiptError.code==='sk_operation_superseded')) throw receiptError;
                    await db.rejectSkIntent(intent);
                    return {error:receiptError};
                }
                if(!prior) {await db.rejectSkIntent(intent);return {error};}
                result=prior;
            }
            await this.finish(db,account,intent,result);
            return {value:{account_id:accountId,...result}};
        });
        if(outcome.error) throw outcome.error;
        return outcome.value!;
    }
    async recoverLogin(db:EmailRepository,accountId:string) {
        const pending=await db.skIntent(accountId);
        if(!pending) return;
        const account=await this.account(db,accountId,null,true);
        if(account.product_status!=='active') return;
        const intent=await db.skIntent(accountId,pending.operation_id);
        if(intent?.state!=='pending') return;
        let committed:ManagedSkDelivery|null;
        try { committed=await this.platform.receipt(intent); }
        catch(error) {
            if(!(error instanceof BusinessError && error.code==='sk_operation_superseded')) throw error;
            await db.rejectSkIntent(intent);
            return;
        }
        if(!committed) return;
        return this.finish(db,account,intent,committed);
    }
    private verify(intent:ManagedSkIntent,r:ManagedSkDelivery) {
        requireValue(r.tenant_id===intent.tenant_id && r.app_id===intent.app_id && !!r.device_id &&
            (!intent.device_id || r.device_id===intent.device_id) && r.key_id!==intent.key_id &&
            /^sk-[a-f0-9]+\.[a-f0-9]+$/.test(r.issued_sk) && r.issued_sk.split('.')[0]==='sk-'+r.key_id,
            'sk_binding_changed','无法确认返回密钥的账号和应用归属。','conflict');
    }
    private async finish(db:EmailRepository,account:ManagedSkAccount,intent:ManagedSkIntent,r:ManagedSkDelivery) {
        this.verify(intent,r);
        requireValue(account.tenant_id===intent.tenant_id && account.upstream_user_id===intent.device_id && (!account.allocation_subject || account.allocation_subject===intent.subject),
            'sk_binding_changed','账号绑定已变更，请联系管理员核实。','conflict');
        const {rows:[token]}=await db.bindToken([digest(r.issued_sk),account.id,r.key_id]);
        requireValue(token?.account_id===account.id,'sk_binding_changed','无法确认密钥归属。','conflict');
        const sealed=this.credential.seal(r.issued_sk);
        await db.finishManagedSk(intent,r,sealed);
        return sealed;
    }
}
