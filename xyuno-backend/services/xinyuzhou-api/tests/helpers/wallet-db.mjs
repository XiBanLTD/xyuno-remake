import {Database} from '../../src/data/database.js';
import {applyMigrations} from '../../src/data/migrations/runner.js';
import {componentMigrations} from '../../src/data/migrations/manifest.js';
import {temporaryPostgres} from './postgres.mjs';
// A disposable cluster with one billing schema per call. `upto` stops after that many billing versions,
// which is how the tests build a database as it was before batch 2.
export function walletCluster(t){
 const pg=temporaryPostgres(),db=new Database(pg.config,'wallet_tests');
 t.after(async()=>{await db.close();pg.close();});
 return {pg,db,async schema(name,upto){
  await db.query(`CREATE SCHEMA ${name}`);
  const versions=componentMigrations('billing',name);
  await db.transaction(c=>applyMigrations(c,name,upto?versions.slice(0,upto):versions));
  return versions;
 }};
}
export function billingCalls(db,schema){
 const call=async(name,args=[])=>(await db.query(`SELECT ${schema}.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) value`,args)).rows[0].value;
 return {call,
  adjust:(u,op,delta,why='test',meta={},t='t')=>call('adjust',[t,u,op,delta,why,JSON.stringify(meta)]),
  adjustFree:(u,op,delta,why='test',meta={},t='t')=>call('adjust_free',[t,u,op,delta,why,JSON.stringify(meta)]),
  issue:(u,op,amount,bucket='general',{limit=9_999_000_000,partial=true,quantum=1,why='reward',meta={},t='t',rev=1}={})=>
   call('issue_timed',[t,u,op,amount,why,JSON.stringify(meta),bucket,limit,partial,quantum,rev]),
  view:(u,t='t')=>call('wallet_balances',[t,u]),
  row:async(u,t='t')=>(await db.query(`SELECT balance::text,held::text,free_balance::text,free_held::text FROM ${schema}.wallets WHERE tenant_id=$1 AND user_id=$2`,[t,u])).rows[0],
 };
}
