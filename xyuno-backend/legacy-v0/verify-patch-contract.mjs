// Execute the fixed authority's patched authorization function; inspect the exact
// transaction additions separately. This does not stand in for the PG suite.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {prepareWorkflowBaseline} from '../../tools/business-v0-local/prepare-baseline.mjs';
const source=prepareWorkflowBaseline();
const {scopedProductAdministrator}=await import(`${source}/services/xinyuzhou-api/backend/product/admin-auth.mjs`);
const token='mk-ops-'+'a'.repeat(64),digest=createHash('sha256').update(token).digest('hex');
let active=true;
const db={query:async(sql,args)=>{assert.match(sql,/NOT disabled AND expires_at>now\(\)/);assert.deepEqual(args,[digest]);return {rows:active?[{id:'restricted-authority-id',tenant_id:'tenant-a'}]:[]};}};
const read=path=>scopedProductAdministrator({method:'GET',headers:{authorization:'Bearer '+token}},new URL('http://isolated/admin/v1/product/'+path),db,'http://unused.invalid');
for(const path of ['session','reviews','reviews/review-a','reviews/review-a/receipt']) assert.deepEqual(await read(path),{id:'restricted-authority-id',tenant_id:'tenant-a',role:'admin',access:'review_tickets'});
for(const path of ['creators','creators/c/receipt','reports','reports/r/receipt','reviewers','reviewers/directory']) await assert.rejects(read(path),{code:'permission_denied'});
active=false;await assert.rejects(read('reviews/review-a/receipt'),{code:'unauthorized'});
const operations=readFileSync(`${source}/services/xinyuzhou-api/backend/product/operations.mjs`,'utf8');
assert.match(operations,/ON CONFLICT\(account_id\) DO UPDATE SET[^`]+attempt=product_creators\.attempt\+1/);
for(const [start,end,check] of [
 ["if (parts[0] === 'creators')", "if (parts[0] === 'reports')",'item.attempt === body.expectedAttempt'],
 ["if (parts[0] === 'reports')", "if (parts[0] === 'tickets')",'item.revision === body.expectedRevision'],
 ['async decideReview(', '\n};','body.expectedAttempt === item.id']
]){
 const offset=operations.indexOf(start,operations.indexOf('async adminWrite'));
 const section=operations.slice(offset,operations.indexOf(end,offset+start.length));
 assert.ok(section.includes(check));assert.ok(section.indexOf(check)<section.indexOf('UPDATE '));
 if(start==='async decideReview(')assert.ok(section.indexOf('FOR UPDATE')<section.indexOf(check));
 else assert.ok(section.indexOf('this.adminOwned(')<section.indexOf(check));
}
assert.match(operations,/SELECT \* FROM product_admin_requests WHERE actor_id=\$1 AND request_id=\$2/);
assert.match(operations,/replay\.fingerprint === hash/);
console.log(JSON.stringify({passed:13,baseline:source,scope:'fixed authority restricted authorization and atomic patch structure; not PG execution'}));
