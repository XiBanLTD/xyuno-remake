import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { domainFixture as fixture } from '../helpers/domain-fixture.mjs';
const backend = '../../backend/';
const { WorksService } = await import(backend + 'works/service.mjs');
const { AssetsService } = await import(backend + 'assets/service.mjs');
const { ProductService } = await import(backend + 'product/service.mjs');

test('publishing pen names survive rename, review, refresh, withdrawal and republication', async t => {
  const f = await fixture(t), { db } = f;
  const assets = new AssetsService(db, { sign: async () => '' }, 'http://unused.test');
  const works = new WorksService(db, assets), product = new ProductService(db, { works });
  works.product = product;
  t.after(async () => { clearInterval(product.dashboardSampler); await product.events.close(); });
  const account = (await db.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id,display,freeze_publication_author)
    VALUES('publisher','fixture','publisher','{"name":"青山"}',true) RETURNING *`)).rows[0];
  const reader = (await db.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id,display)
    VALUES('reader','fixture','reader','{"name":"普通作者"}') RETURNING *`)).rows[0];
  const run = fn => db.transaction(fn);
  const create = (owner, name) => run(c => works.create(c, owner, { kind: 'character', name, content: { identity: '测试身份' } }));
  const publish = (owner, work, visibility = 'public') => run(c => works.publish(c, owner, { work_id: work.id, visibility }));
  const read = pub => run(c => works.publicGet(c, reader, pub.id));
  const approve = pub => product.adminHandle({ actor: { id: 'operator', role: 'superadmin' }, method: 'POST',
    path: '/admin/v1/product/reviews/' + pub.review_id + '/decision', body: { status: 'approved', age_rating: 'general' }, requestId: randomUUID() });
  const rename = (owner, name) => db.query('UPDATE accounts SET display=$2,revision=revision+1 WHERE id=$1', [owner.id, JSON.stringify({ name })]);
  const a = await create(account, '作品A'), privateWork = await create(account, '尚未发布');
  const privatePub = await publish(account, privateWork, 'private');
  assert.equal(privatePub.author_name, null);
  const pa = await publish(account, a);
  assert.equal(pa.author_name, '青山');
  assert.equal(pa.review_status, 'pending');
  await assert.rejects(run(c => works.publish(c, reader, { work_id: a.id, visibility: 'public' })), { code: 'not_found' });
  await assert.rejects(run(c => works.publish(c, account, { work_id: a.id, visibility: 'public', author_name: '伪造署名' })), { code: 'unknown_field' });
  await rename(account, '听雨'); // Intentionally retain stale account object.
  await approve(pa);
  const b = await create(account, '作品B'), pb = await publish(account, b);
  await approve(pb);
  assert.equal((await read(pa)).author_name, '青山');
  assert.equal((await read(pb)).author_name, '听雨');
  const privatePublished = await run(c => works.publicationUpdate(c, account, privatePub.id, { revision: privatePub.revision, visibility: 'public' }));
  assert.equal(privatePublished.author_name, '听雨');
  await approve(privatePublished);
  const latest = await read(pa);
  const refreshed = await run(c => works.publicationUpdate(c, account, pa.id, { revision: latest.revision, visibility: 'public', refresh_content: true }));
  await approve(refreshed);
  const afterRefresh = await read(pa);
  assert.equal(afterRefresh.author_name, '青山');
  const withdrawn = await run(c => works.publicationUpdate(c, account, pa.id, { revision: afterRefresh.revision, visibility: 'private' }));
  const reexposed = await run(c => works.publicationUpdate(c, account, pa.id, { revision: withdrawn.revision, visibility: 'public' }));
  await approve(reexposed);
  assert.equal((await read(pa)).author_name, '青山');
  const republished = await publish(account, a);
  assert.equal(republished.author_name, '青山');
  await approve(republished);
  const query = new URLSearchParams('limit=100');
  const catalog = await run(c => product.catalogWorks(c, { account: reader, query }));
  assert.equal(catalog.items.find(x => x.id === pa.id).author_name, '青山');
  assert.equal(catalog.items.find(x => x.id === pb.id).author_name, '听雨');
  const status = await run(c => product.catalogStatus(c, { account: reader, query: new URLSearchParams('ids=' + pa.id), safety: { youth_enabled: false } }));
  assert.equal(status.items[0].author_name, '青山');
  const discovery = await works.discovery(reader, { limit: 100, cursor: '' });
  assert.equal(discovery.items.find(x => x.id === pa.id).author_name, '青山');
  await run(c => product.workLike(c, { account: reader, body: { liked: true }, params: [pa.id] }));
  const liked = await run(c => product.likedWorks(c, { account: reader, query }));
  assert.equal(liked.items.find(x => x.id === pa.id).author_name, '青山');
  const ordinary = await publish(reader, await create(reader, '普通作品'));
  await approve(ordinary);
  await rename(reader, '普通新昵称');
  assert.equal((await read(ordinary)).author_name, '普通新昵称');
  const concurrent = await create(account, '并发发布');
  const parallel = await Promise.all([publish(account, concurrent), publish(account, concurrent)]);
  assert(parallel.every(x => x.author_name === '听雨'));
  await rename(account, '');
  await assert.rejects(publish(account, await create(account, '空昵称拒绝')), { code: 'author_name_required' });
  assert.equal((await read(pa)).author_name, '青山');
  await db.migrate(); // Incremental migration remains repeatable and preserves names.
  assert.equal((await read(pa)).author_name, '青山');
});
