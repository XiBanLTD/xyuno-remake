import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PgModelPriceTickets} from '../../src/data/model-price-tickets.js';
import type {Database} from '../../src/data/database.js';

test('first ticket binds version; concurrent republication cannot overwrite it; execution replay bypasses tickets',async()=>{
 let version:number|null=null, exists=false, replay=false;
 const calls:string[]=[];
 const client={query:async(sql:string,args:unknown[]=[])=>{
  calls.push(sql);
  if(sql.includes('SELECT upstream_user_id'))return {rows:[{upstream_user_id:'owner'}],rowCount:1};
  if(sql.includes('.executions'))return {rows:[],rowCount:replay?1:0};
  if(sql.includes('INSERT INTO')){assert.match(sql,/ON CONFLICT DO NOTHING/);if(!exists){version=args[6] as number;exists=true;}}
  if(sql.includes('model_version IS NOT DISTINCT'))return {rows:[],rowCount:version===args[6]?1:0};
  return {rows:[{}],rowCount:1};
 }};
 const db={transaction:async(fn:(c:typeof client)=>unknown)=>fn(client)} as unknown as Database;
 const tickets=new PgModelPriceTickets(db,'node','billing');
 assert.equal(await tickets.authorize('a','t','r','m','price:m:1',7),true);
 assert.equal(await tickets.authorize('a','t','r','m','price:m:1',8),false);
 assert.equal(version,7);
 replay=true;calls.length=0;
 assert.equal(await tickets.authorize('a','t','r','m','price:m:2',9),true);
 assert.equal(calls.some(s=>s.includes('INSERT INTO')),false);assert.equal(version,7);
});
