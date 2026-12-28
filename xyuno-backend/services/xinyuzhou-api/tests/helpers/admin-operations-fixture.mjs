import {Database} from '../../src/data/database.js';
import {BillingService} from '../../src/runtime/billing.js';
import {ProductService} from '../../src/runtime/product.js';
import {temporaryPostgres} from './postgres.mjs';
/**
 * A real product service on a throwaway PostgreSQL, called through `adminHandle` with the raw method and path the API passes in.
 * `snapshots` collects the options of every transaction the admin service opens, so a test can see which requests ran in a read-only snapshot.
 */
export async function adminFixture(t,{schema='admin_dispatch'}={}){
 const pg=temporaryPostgres(),db=new Database(pg.config,schema),billing=new BillingService(db,{schema:schema+'_billing'});
 const product=new ProductService(db,{billing,background:false});
 t.after(async()=>{await product.stopBackground();await product.events.close();await db.close();await pg.close();});
 await db.migrate();await product.migrate();await billing.migrate();await db.query('CREATE TABLE IF NOT EXISTS browser_sessions (digest text PRIMARY KEY,account_id text NOT NULL REFERENCES accounts(id),credential text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),idle_until timestamptz NOT NULL,expires_at timestamptz NOT NULL); ALTER TABLE browser_sessions ADD COLUMN IF NOT EXISTS support_only boolean NOT NULL DEFAULT false');
 const snapshots=[],transaction=db.transaction.bind(db);
 db.transaction=(run,options)=>{snapshots.push(options);return transaction(run,options);};
 const root={id:'root',role:'superadmin'},admin={id:'operator',role:'admin',tenant_id:'tenant'},other={id:'other-operator',role:'admin',tenant_id:'other'},dealer={id:'dealer',role:'dealer',tenant_id:'tenant'};
 let sequence=0;
 const call=(path,{method='GET',body={},who=admin,key='admin-key-'+(++sequence),query='',expectedCaseAttempt,replayOnly}={})=>
  product.adminHandle({actor:who,method,path:'/admin/v1/product'+path,url:new URL('http://local'+path+'?'+query),body,requestId:key,expectedCaseAttempt,replayOnly});
 const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0];
 const count=async(sql,args=[])=>Number((await db.query(sql,args)).rows[0].n);
 return {db,billing,product,call,one,count,snapshots,root,admin,other,dealer};
}
