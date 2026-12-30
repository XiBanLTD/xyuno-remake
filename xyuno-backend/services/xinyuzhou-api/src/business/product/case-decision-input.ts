import { fields, requireValue, text } from '../rules.js';
import { enumValue } from './values.js';
import type { CaseDomain } from '../ports/case-archive.js';

/** Shared by the operator entrance and the Client execution boundary. */
export function validateCaseDecision(domain:CaseDomain,body:unknown): asserts body is Record<string,unknown> {
    if(domain==='creator_settlement') {
        fields(body,['conclusion','reason','work_order_revision']);
        enumValue(body.conclusion,['approved','rejected'],'conclusion');
        text(body.reason,'reason',2000,body.conclusion==='rejected');
        return;
    }
    if(domain==='notice_grant') {
        fields(body,['conclusion','reason','work_order_revision']);
        enumValue(body.conclusion,['approved','rejected'],'conclusion');
        text(body.reason,'reason',2000,body.conclusion==='rejected');
        return;
    }
    if(domain==='payment_review') {
        fields(body,['conclusion','reason','work_order_revision']);
        enumValue(body.conclusion,['verified_paid','verified_unpaid','refund_handled','no_action'],'conclusion');
        text(body.reason,'reason',2000,true);
        return;
    }
    if(domain==='report') {
        fields(body,['resolution','action','conclusion']);
        text(body.resolution,'resolution',2000,true);
        enumValue(body.action||'none',['none','hide','suspend','hide_suspend','reject_review'],'action');
        if(body.conclusion!==undefined) enumValue(body.conclusion,['upheld','dismissed'],'conclusion');
        requireValue(body.conclusion!=='dismissed' || (body.action??'none')==='none','invalid_action','举报不成立不可执行处罚。');
        if(body.action==='hide_suspend' || body.action==='reject_review')
            requireValue(body.conclusion==='upheld','invalid_action','该处罚需要举报成立。');
        return;
    }
    fields(body,domain==='review'?['status','reason','age_rating','action']:['status','reason']);
    enumValue(body.status,['approved','rejected'],'status');
    text(body.reason||'','reason',2000);
    if(domain==='support') requireValue(typeof body.reason==='string' && body.reason.trim(),'reason_required','请填写客服审核意见。');
    if(domain==='review' && body.action!==undefined) requireValue(body.action==='release' && body.status==='approved','invalid_action','发放要求审核通过。');
    if(domain==='review') enumValue(body.age_rating||'unrated',['general','adult','unrated'],'age_rating');
}
