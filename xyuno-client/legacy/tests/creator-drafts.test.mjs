import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const compiled = await build({ entryPoints: ['src/services/creator-drafts.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { creatorCards, creatorDraftCards, retainRecentDrafts } = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
const role = n => ({ id: 'r' + n, name: '角色' + n, updatedAt: `2026-10-${String(n + 1).padStart(2, '0')}T00:00:00Z` });
const fixture = () => ({ roles: Array.from({ length: 9 }, (_, n) => role(n)), drafts: { 'role:r8': { ...role(8), updatedAt: '2026-10-29T00:00:00Z' }, 'story:s1': { id: 's1' } } });
test('cards sort newest first, include unsaved drafts and deduplicate work/editor copies', () => {
  const owner = fixture();owner.drafts['role:r9'] = role(9);
  assert.deepEqual(creatorCards(owner.roles, owner.drafts).map(r => r.id), ['r8','r9','r7','r6','r5','r4','r3','r2','r1','r0']);
  assert.equal(owner.roles[0].id, 'r0');
});
test('conversation copies and their legacy drafts never enter creator cards or retention', async () => {
  const owner = { roles: Array.from({length: 8}, (_, n) => ({...role(n), sourcePublicationId:'pub1'})), drafts: {'role:manual':{...role(0), id:'manual'}} };
  owner.drafts['role:r0'] = role(0); // Old caches may not contain provenance.
  assert.deepEqual(creatorCards(owner.roles, owner.drafts).map(r => r.id), ['manual']);
  assert.equal(await retainRecentDrafts({owner, current:()=>true,
    statuses:async()=>Object.fromEntries([...owner.roles.map(r=>[r.id,'draft']),['manual','draft']]),
    remove:async()=>assert.fail('Chat copies must not evict the manual draft')}), 0);
});
test('draft cards show the explicit snapshot, while reviewed cards keep the formal work', () => {
  const saved = role(1), draft = {...saved, name:'最新手动草稿'};
  const drafts = {'role:r1':draft};
  assert.equal(creatorCards([saved],drafts,{r1:'draft'})[0].name,draft.name);
  for(const status of ['pending','approved','rejected','local']) assert.equal(creatorCards([saved],drafts,{r1:status})[0].name,saved.name);
});
test('retention removes actual old drafts only; published/pending/rejected and stories survive', async () => {
  const owner = fixture(), deleted = [];
  const statuses = Object.fromEntries(owner.roles.map(r => [r.id, 'draft']));
  Object.assign(statuses, { r0:'approved', r1:'pending', r2:'rejected' });
  assert.equal(await retainRecentDrafts({ owner, current: () => true, statuses: async () => statuses, remove: async id => { deleted.push(id); owner.roles = owner.roles.filter(r=>r.id!==id); delete owner.drafts['role:'+id]; } }), 1);
  assert.deepEqual(deleted, ['r3']);assert.ok(owner.drafts['story:s1']);
});
test('query failure, account change and deletion failure do not continue pruning', async () => {
  for (const mode of ['query','account','delete']) {
    const owner=fixture();let current=true, calls=0;
    const op=retainRecentDrafts({owner,current:()=>current,statuses:async()=>{if(mode==='query')throw Error('offline');if(mode==='account')current=false;return Object.fromEntries(owner.roles.map(r=>[r.id,'draft']));},remove:async()=>{calls++;throw Error('delete failed');}});
    if(mode==='account')assert.equal(await op,0);else await assert.rejects(op);
    assert.equal(calls,mode==='delete'?1:0);assert.equal(owner.roles.length,9);
  }
});
test('concurrent cleanup coalesces and rechecks newer edits/status before the next deletion', async () => {
  const owner=fixture();let reads=0;const deleted=[];
  const options={owner,current:()=>true,statuses:async()=>{reads++;return Object.fromEntries(owner.roles.map(r=>[r.id,reads>1&&r.id==='r1'?'pending':'draft']));},remove:async id=>{deleted.push(id);owner.roles=owner.roles.filter(r=>r.id!==id);}};
  const a=retainRecentDrafts(options), b=retainRecentDrafts(options);assert.equal(a,b);await a;
  assert.deepEqual(deleted,['r0','r2','r3']);assert.ok(owner.roles.some(r=>r.id==='r1'));
});

test('local works never consume the five manual-draft slots', async () => {
  const owner=fixture();owner.drafts['role:manual']={...role(0),id:'manual'};
  assert.equal(await retainRecentDrafts({owner,current:()=>true,statuses:async()=>({...Object.fromEntries(owner.roles.map(r=>[r.id,'local'])),manual:'draft'}),remove:async()=>assert.fail('Local works must survive retention')}),0);
});

test('explicit editing drafts appear alongside formal states and retention only removes the draft', async () => {
  const roles = Array.from({length:6}, (_, n) => role(n));
  const drafts = Object.fromEntries(roles.map(r => ['role:' + r.id, {...r, name:'暂存' + r.name}]));
  const owner = {roles, drafts}, statuses = {r0:'local',r1:'approved',r2:'pending',r3:'rejected',r4:'local',r5:'local'};
  assert.equal(creatorDraftCards(roles, drafts, statuses).length, 6);
  assert.equal(creatorDraftCards(roles, drafts, statuses).at(-1).name, '暂存角色0');
  const removed=[];
  assert.equal(await retainRecentDrafts({owner,current:()=>true,statuses:async()=>statuses,remove:async(id,status)=>{removed.push([id,status]);delete drafts['role:'+id];}}),1);
  assert.deepEqual(removed,[['r0','local']]);assert.equal(owner.roles.length,6);
  assert.equal(creatorDraftCards(roles,drafts,statuses).length,5);
});

test('draft order uses its own saved time; formal updates and deletion do not alter it', () => {
  const drafts = {'role:r0':role(0),'role:r1':role(1)};
  const roles = [{...role(0),updatedAt:'2026-11-04T00:00:00Z'},role(1)];
  assert.deepEqual(creatorDraftCards(roles,drafts,{r0:'local',r1:'approved'}).map(r=>r.id),['r1','r0']);
  assert.deepEqual(creatorDraftCards([],drafts,{r0:'draft',r1:'draft'}).map(r=>r.id),['r1','r0']);
});
