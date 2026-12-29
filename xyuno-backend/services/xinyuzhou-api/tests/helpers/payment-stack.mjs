import {randomUUID} from 'node:crypto';
import {adminFixture} from './admin-operations-fixture.mjs';
import {PgPaymentUnit} from '../../src/data/repositories/payments.js';
import {PaymentService} from '../../src/business/payments/service.js';
import {paymentScope} from '../../src/runtime/payment-scope.js';
import {wechatPlatform,alipayPlatform} from './payment-fixtures.mjs';
export const P=1_000_000;
/**
 * The payment use cases on a real database with offline platforms. `ledgerFails` makes the next credits fail, which is how a test
 * interrupts delivery between the committed receipt and the committed credit.
 */
export async function paymentStack(t,{schema='pay_case',channels=['wechat','alipay'],newOrders=['wechat','alipay'],processing=true}={}){
 const f=await adminFixture(t,{schema});
 const wx=wechatPlatform(t),ali=alipayPlatform(t),map=new Map(),state={ledgerFails:false};
 if(channels.includes('wechat'))map.set('wechat',wx.channel());
 if(channels.includes('alipay'))map.set('alipay',ali.channel());
 const base=paymentScope(f.billing);
 const unit=new PgPaymentUnit(f.db,f.billing.schema,connection=>{
  const scope=base(connection),credit=scope.ledger.credit;
  return {...scope,ledger:{...scope.ledger,credit:async(...args)=>{if(state.ledgerFails)throw new Error('ledger unavailable');return credit(...args);}}};
 });
 const service=new PaymentService(unit,map,{processing,newOrders:new Set(newOrders)});
 const accounts=new Map();
 const stack={...f,wx,ali,unit,service,state,map,
  async account(id,tenant='t'){
   await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES($1,$2,$3,'{}') ON CONFLICT DO NOTHING",[id,tenant,'up-'+id]);
   const a={id,tenant_id:tenant,upstream_user_id:'up-'+id,product_status:'active'};accounts.set(id,a);return a;
  },
  offer:(sku,extra={})=>unit.transaction(s=>s.payments.saveOffer({tenant_id:'*',sku,revision:1,kind:'credits',name:sku,amount_minor:600,base_points:6,first_bonus_points:2,regular_bonus_points:1,days:null,channels:['wechat','alipay'],enabled:true,updated_by:'boss',...extra})),
  create:(account,sku,channel='wechat',{revision,membership=false}={})=>unit.transaction(async s=>{
   const offer=await s.payments.offer(account.tenant_id,sku);
   const first=!(await s.payments.history(account.id,sku)).some(h=>!h.ordinary_pending&&(h.status!=='cancelled'||!!h.review));
   const quote=revision??(offer.revision+(offer.kind==='credits'&&offer.first_bonus_points>0&&!first?2**52:0));
   return service.createOrder(s,account,{sku,expected_revision:quote,payment:{channel,client:'qr'}},membership);
  }),
  attempt:async id=>(await f.db.query('SELECT order_id,channel,state,review,token,due_at,failures,last_result,issued_at,out_trade_no,code_url FROM payment_attempts WHERE order_id=$1',[id])).rows[0],
  order:async id=>(await f.db.query('SELECT id,status,paid_at FROM product_orders WHERE id=$1',[id])).rows[0],
  receipts:async()=>(await f.db.query('SELECT order_id,transaction_id,delivered_at,payer_total FROM payment_receipts ORDER BY received_at,order_id')).rows,
  reviews:async(where='true')=>(await f.db.query(`SELECT order_id,peer_order_id,kind,status,evidence FROM payment_reviews WHERE ${where} ORDER BY created_at,order_id`)).rows,
  credits:async id=>(await f.db.query(`SELECT count(*)::int n,coalesce(sum(amount),0)::bigint amount FROM ${f.billing.schema}.entries WHERE operation_id=$1`,['adjust:order:'+id])).rows[0],
  balance:async a=>Number((await f.billing.wallet(a)).balance),
  /** Moves an order's deadline into the past (or near) the way time would; the frozen-column trigger is lifted for the test only. */
  async age(id,seconds){
   await f.db.query('ALTER TABLE payment_attempts DISABLE TRIGGER payment_attempt_frozen');
   try{await f.db.query("UPDATE payment_attempts SET expires_at=clock_timestamp()+($2::int*interval '1 second') WHERE order_id=$1",[id,seconds]);}
   finally{await f.db.query('ALTER TABLE payment_attempts ENABLE TRIGGER payment_attempt_frozen');}
  },
  due:id=>f.db.query("UPDATE payment_attempts SET due_at=clock_timestamp()-interval '1 second' WHERE order_id=$1",[id]),
  /** The notification as it reaches the merchant: verified by the channel, then given to the service. */
  async notify(platform,channel,notice){
   const {verifyNotification}=map.get(channel);
   return service.acceptNotification(channel,verifyNotification.call(map.get(channel),{contentType:notice.contentType,contentEncoding:notice.contentEncoding,headers:notice.headers,body:notice.raw}));
  },
 };
 return stack;
}
export const newId=()=>randomUUID().replaceAll('-','');
