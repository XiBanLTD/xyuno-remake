import type { WorkflowService } from '../../business/cases/workflows.js';
import { grantInput, grantOperationId } from '../../business/product/account-credit-grant.js';
import { BusinessError, methodNotAllowed, requireValue } from '../errors.js';
import { legacyAsync } from '../failures.js';
import { forwardAdmin, type AdminPeer } from '../review-http.js';
import type { AdminRequest } from '../router.js';

export const creditApplicationPath = /^\/admin\/v1\/product\/accounts\/([^/]+)\/credit-grants(?:\/([^/]+))?\/?$/;

export function creditApplication(service: WorkflowService | undefined, peer: AdminPeer | undefined, input: AdminRequest) {
    return legacyAsync(async () => {
        const [,accountId,operation] = creditApplicationPath.exec(input.path)!;
        const receiptOnly = input.method === 'GET' && !!operation;
        if (!(receiptOnly || input.method === 'POST' && !operation)) methodNotAllowed(operation ? ['GET'] : ['POST'], '该入口仅支持提交申请或查询申请回执。');
        const key = grantOperationId(operation || input.requestId);
        const credit = receiptOnly ? undefined : grantInput(input.body);
        const request = {actor:input.actor, key, path:input.path.replace(/\/$/,''), body:input.body, query:{}};
        const existing = await service?.lookupCreditRequest(request,accountId,key);
        let receipt = existing?.found ? existing.result : undefined;
        if (!receipt) {
            // Older versions posted grants directly. Their confirmed operation IDs
            // must never open an additional work order for the same money.
            const path = '/admin/v1/product/accounts/' + accountId + '/credit-grants/' + key;
            const url = new URL(path,input.url);
            if (!receiptOnly) url.searchParams.set('check_reuse','1');
            const legacy = await forwardAdmin(peer,{...input,path,url,method:'GET',body:undefined});
            if (legacy.found) receipt = {...legacy.result, legacy_direct:true};
        }
        if (receiptOnly) return receipt ? {found:true,result:receipt} : {found:false};
        if (receipt && credit) {
            requireValue(receipt.amount_microcredits === credit.amount_microcredits && receipt.reason === credit.reason,
                'idempotency_conflict','此编号已用于另一笔积分申请或发放。',409);
            return receipt;
        }
        if (!service) throw new BusinessError(503, 'case_archive_required', '积分发放申请需要先启用审核工单。');
        const path = '/admin/v1/product/billing';
        const url = new URL(path,input.url);
        url.searchParams.set('account_id',accountId);
        url.searchParams.set('limit','1');
        const billing = await forwardAdmin(peer,{...input,path,url,method:'GET',body:undefined});
        requireValue(billing.account?.id === accountId && typeof billing.account.tenant_id === 'string' &&
            typeof billing.account.upstream_user_id === 'string' && billing.account.upstream_user_id.length > 0,
            'invalid_admin_response','未能核实该账号的计费身份。',502);
        requireValue(billing.can_grant === true,'account_unavailable','该账号当前不能申请发放积分。',409);
        return service.requestCredit(request,{id:accountId, tenant_id:billing.account.tenant_id,
            upstream_user_id:billing.account.upstream_user_id, display:billing.account.display?.name || accountId},credit!);
    });
}
