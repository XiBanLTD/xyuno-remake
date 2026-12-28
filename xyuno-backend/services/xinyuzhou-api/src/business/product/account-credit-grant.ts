import {createHash} from 'node:crypto';
import {BILLING_MAX} from '../billing/service.js';
import type {AdminActor,AdminScope} from '../ports/product-operations-admin.js';
import {fields,requireValue,text} from '../rules.js';

export const accountCreditGrantPermission = 'product.account.credit.grant';

export function mayGrantAccountCredit(actor: {role: string; permissions?: unknown; capabilities?: unknown}): boolean {
    return actor.role === 'superadmin' || [actor.permissions, actor.capabilities].some(
        grants => Array.isArray(grants) && grants.includes(accountCreditGrantPermission));
}

export const accountCreditGrantPath = /^\/accounts\/([^/]+)\/credit-grants(?:\/([^/]+))?$/;
export function grantOperationId(value:unknown) {
    requireValue(typeof value==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value),
        'invalid_operation_id','积分发放需要有效的 UUID 操作编号。');
    return value.toLowerCase();
}
export function grantInput(body:unknown) {
    fields(body,['amount','reason']);
    requireValue(typeof body.amount==='string' && body.amount.length<=32 && /^[0-9]+(?:\.[0-9]{1,6})?$/.test(body.amount),
        'invalid_credit_amount','请输入正数积分，最多六位小数。');
    const [whole,fraction='']=body.amount.split('.');
    const units=BigInt(whole)*1_000_000n+BigInt(fraction.padEnd(6,'0'));
    requireValue(units>0n && units<=BigInt(BILLING_MAX),'invalid_credit_amount','积分金额超出允许范围。');
    const reason=text(typeof body.reason==='string'?body.reason.trim():body.reason,'发放原因',200,true);
    return {amount_microcredits:Number(units),reason};
}
export interface CreditOrder {
    order_id:string; account_id:string; tenant_id:string; billing_user_id:string; applicant_id:string;
    amount_microcredits:number; work_order_revision:number; reason:string; decision:'approved';
}
function approvedOrder(body:unknown):CreditOrder {
    fields(body,['order_id','account_id','tenant_id','billing_user_id','applicant_id','amount_microcredits','reason','decision','work_order_revision']);
    const id=grantOperationId(body.order_id);
    requireValue(body.decision==='approved','approval_required','工单尚未批准。','forbidden');
    const revision=body.work_order_revision;
    requireValue(typeof revision==='number' && Number.isSafeInteger(revision) && revision>0,'revision_required','审批版本无效。');
    const amount=body.amount_microcredits;
    requireValue(typeof amount==='number' && Number.isSafeInteger(amount) && amount>0 && amount<=BILLING_MAX,
        'invalid_credit_amount','积分金额超出允许范围。');
    return {order_id:id,account_id:text(body.account_id,'account_id',200,true),tenant_id:text(body.tenant_id,'tenant_id',200,true),
        billing_user_id:text(body.billing_user_id,'billing_user_id',200,true),applicant_id:text(body.applicant_id,'applicant_id',200,true),
        amount_microcredits:amount, work_order_revision:revision, reason:text(body.reason,'发放原因',200,true),decision:'approved'};
}
export async function handleCreditOrder(c:AdminScope,actor:AdminActor,tenant:string|null,body:unknown,receiptOnly:boolean) {
    const order=approvedOrder(body);
    requireValue(tenant===null || order.tenant_id===tenant,'permission_denied','该工单不在当前审核人租户范围内。','forbidden');
    const auditId='op_credit_order_'+order.order_id;
    await c.repository.lockOperator([auditId]);
    const account=(await c.repository.billingAccount([order.account_id,order.tenant_id],true)).rows[0];
    requireValue(account,'not_found','账号不存在或无权访问。','missing');
    const receipt=await c.repository.grantReceipt(auditId);
    if(receipt) {
        requireValue(receipt.resource_id===order.account_id && receipt.tenant_id===order.tenant_id &&
            Object.entries(order).every(([key,value])=>receipt.details[key]===value),'idempotency_conflict','工单回执与申请内容不一致。','conflict');
        return receiptOnly ? {found:true,result:receipt.details} : receipt.details;
    }
    if(receiptOnly) return {found:false};
    requireValue(account.product_status==='active','account_unavailable','只能向正常账号发放积分。','conflict');
    requireValue(account.upstream_user_id===order.billing_user_id,'billing_identity_changed','账号计费身份已发生变化。','conflict');
    const adjusted=await (await c.requireBilling()).credit(account,{amount:order.amount_microcredits,reason:order.reason,
        operationId:'admin-credit-order:'+order.order_id,metadata:{source:'admin_credit_grant',account_id:account.id,order_id:order.order_id,
        applicant_id:order.applicant_id,actor_id:actor.id}});
    const result={...order,operation_id:order.order_id,reviewer_id:actor.id,entry_id:adjusted.entry_id,
        wallet:{balance:adjusted.balance,held:adjusted.held,available:adjusted.available}};
    await c.repository.auditDetailed([auditId,actor.id,account.tenant_id,'account_credit_grant',account.id,JSON.stringify(result)]);
    return result;
}

export async function legacyCreditReceipt(c:AdminScope,actor:AdminActor,tenant:string|null,accountId:string,op:string,checkReuse:boolean) {
    requireValue(mayGrantAccountCredit(actor),'permission_denied','没有发放积分的权限。','forbidden');
    const operation=grantOperationId(op);
    const account=(await c.repository.billingAccount([accountId,tenant],true)).rows[0];
    requireValue(account,'not_found','账号不存在或无权访问。','missing');
    const auditId='op_credit_'+createHash('sha256').update(JSON.stringify([actor.id,operation])).digest('hex');
    const saved=await c.repository.legacyGrantReceipt(actor.id,operation,auditId);
    if(!saved) return {found:false};
    if(saved.resource_id!==account.id || saved.tenant_id!==account.tenant_id) {
        requireValue(!checkReuse,'idempotency_conflict','操作编号已用于另一笔积分发放。','conflict');
        return {found:false};
    }
    return {found:true,result:saved.result};
}
