import {customers} from './accounts'
import {maxMicrocredits} from '../../../live/domains/accounts/credit-grant-amount'
import {object,rows,str,type Row} from '../../../live/infra/api'
import {DemoFailure,type DemoContext} from './state'

export const demoAccountId='demo-account-1'
export function demoWallet(ctx:DemoContext, id:string) {
  const account=customers(ctx.db).find(row=>row.id===id && row.product_status!=='deleted');
  if(!account)throw new DemoFailure('账号不存在。',404,'not_found');
  if(!account.upstream_user_id)throw new DemoFailure('该账号尚未绑定计费资源。',409,'billing_unavailable');
  const entries=ctx.db.tables['demo-credit-ledger']??=[];
  const history=id===demoAccountId ? [{kind:'settle',id:'entry-1',amount:-2800,request_id:'demo-request-1',
    created_at:ctx.db.tables['model-usage'][0].created_at}] : [];
  const grants=entries.filter(row=>row.account_id===id);
  const balance=grants.length ? Number(object(grants[0].wallet).balance) : id===demoAccountId ? 9997200 : 0;
  return {account,wallet:{balance,available:balance,held:0},history:[...grants,...history]};
}

export function applyApprovedCredit(ctx:DemoContext,order:Row,reviewer:string) {
  const evidence=object(order.evidence);
  const entries=ctx.db.tables['demo-credit-ledger']??=[];
  const receipt=entries.find(row=>row.order_id===order.id);
  if(receipt)return object(receipt.receipt);
  const {account,wallet}=demoWallet(ctx,str(order.account_id));
  if(account.product_status!=='active')throw new DemoFailure('只能向正常账号发放积分。',409,'account_unavailable');
  if(account.tenant_id!==order.tenant_id || account.upstream_user_id!==evidence.upstream_user_id)
    throw new DemoFailure('账号计费身份已发生变化。',409,'billing_identity_changed');
  const amount=Number(evidence.amount_microcredits);
  if(amount>maxMicrocredits-wallet.balance)throw new DemoFailure('余额超出允许范围。');
  const balance=wallet.balance+amount;
  const result={order_id:order.id,account_id:order.account_id,amount_microcredits:amount,reason:evidence.reason,
    applicant_id:evidence.applicant_id,reviewer_id:reviewer,operation_id:order.id,entry_id:crypto.randomUUID(),wallet:{balance,available:balance,held:0}};
  const at=new Date().toISOString();
  entries.unshift({...result,id:result.entry_id,actor_id:reviewer,kind:'credit',amount,held_change:0,created_at:at,receipt:result});
  account.actions=[{action:'account_credit_grant',actor_id:reviewer,created_at:at,details:{...result}},...rows(account.actions)];
  return result;
}
