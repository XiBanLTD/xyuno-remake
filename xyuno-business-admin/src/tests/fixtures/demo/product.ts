import {demoTaxonomy} from './taxonomy'
import {object,type Row} from '../../../live/infra/api'
import {demoAccountsProduct, demoCustomerSk, validateDemoToken} from './accounts'
import {creditReceipt,demoWorkflowsProduct} from './workflows'
import {demoOverviewProduct} from './overview'
import {demoCommerce,seedOperations} from './commerce'
import {demoDatabase,persistDemo,DemoFailure,type DemoContext} from './state'

async function digest(value:string){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
}

export async function demoProductRequest(token:string,path:string,method:string,body:Row={},operationKey=''):Promise<Row> {
  const url=new URL(path,'https://local-demo.invalid/')
  const segments=url.pathname.slice(1).split('/').map(decodeURIComponent)
  if(segments.shift()!=='product')throw new DemoFailure('演示模式未开放此服务接口。',404)
  const writing=method!=='GET'
  const fingerprint=writing&&operationKey?await digest(JSON.stringify([method,path,body])):''
  const run=async()=>{
    const db=demoDatabase()
    const actor=validateDemoToken(db,token)
    if(actor.role!=='superadmin')throw new DemoFailure('该本机演示数据集仅向演示超级管理员开放。',403,'permission_denied')
    seedOperations(db)
    const ctx:DemoContext={token,segments,query:url.searchParams,method,body,operationKey,db}
    if(segments.length===3 && segments[0]==='accounts' && segments[2]==='sk'){
      const result=demoCustomerSk(ctx)
      persistDemo(db)
      return result
    }
    const history=db.tables['demo-command-history']??=[]
    if(fingerprint){
      const earlier=history.find(row=>row.key===operationKey&&row.actor===actor.id)
      if(earlier){
        if(earlier.fingerprint!==fingerprint)throw new DemoFailure('操作编号已用于其他提交。',409,'idempotency_conflict')
        if(segments[0]==='accounts' && segments[2]==='credit-grants'){
          const receipt=object(earlier.result);
          if(receipt.entry_id && receipt.wallet)return {...receipt,legacy_direct:true};
          const order=db.tables['work-orders'].find(o=>o.id===receipt.work_order_id);
          if(!order)throw new DemoFailure('演示积分申请缺少工单。',409);
          return creditReceipt(order);
        }
        return structuredClone(earlier.result as Row)
      }
    }
    const result=demoTaxonomy(ctx)??await demoAccountsProduct(ctx)??await demoWorkflowsProduct(ctx)??await demoOverviewProduct(ctx)??demoCommerce(ctx)
    if(result===undefined)throw new DemoFailure('此操作尚未接入本机演示数据。',404,'demo_not_available')
    if(fingerprint)history.push({actor:actor.id,key:operationKey,fingerprint,result:structuredClone(result)})
    persistDemo(db)
    return result
  }
  // Serialize snapshot reads and commits across tabs so concurrent actions cannot lose an update.
  return navigator.locks.request('xyuno-business-demo-product',run)
}
