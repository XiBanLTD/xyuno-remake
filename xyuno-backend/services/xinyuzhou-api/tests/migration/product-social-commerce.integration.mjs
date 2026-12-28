// Isolated PostgreSQL resources and the actual billing ledger; no real identities,
// upstream calls, production schema writes, payment providers or service restarts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Database } from '../../src/runtime/legacy-database.js';
import { temporaryPostgres } from '../helpers/postgres.mjs';
import { BillingService } from '../../src/runtime/billing.js';
import { BrowserSessions } from '../../src/runtime/legacy-auth.js';
import { ProductService } from '../../src/runtime/product.js';
import { WorksFacade as WorksService } from '../../src/runtime/works.js';
import { AssetsService } from '../../src/runtime/assets.js';

test('product resources: scoped social, immutable reviews, durable cursors and atomic sandbox accounting', async (t) => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 20),
    schema = 'product_test_' + suffix,
    billingSchema = 'product_bill_' + suffix;
  const postgres = temporaryPostgres();
  const db = new Database(postgres.config, schema),
    billing = new BillingService(db, { schema: billingSchema });
  let product;
  t.after(async () => {
    assert.match(schema, /^product_test_[a-f0-9]{20}$/);
    assert.match(billingSchema, /^product_bill_[a-f0-9]{20}$/);
    await db.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await db.pool.query(`DROP SCHEMA IF EXISTS "${billingSchema}" CASCADE`);
    clearInterval(product?.dashboardSampler);
    await db.close();
    postgres.close();
  });
  await db.migrate();
  await billing.migrate();
  const assets = new AssetsService(
    db,
    { sign: async (key) => 'https://assets.test/' + encodeURIComponent(key) },
    'http://unused.test',
  );
  const works = new WorksService(db, assets);
  product = new ProductService(db, { billing, works });
  works.product = product;
  await product.migrate();
  await new BrowserSessions(db).migrate();
  const accounts = {};
  for (const [name, tenant] of [
    ['alice', 'tenant-a'],
    ['bob', 'tenant-a'],
    ['carol', 'tenant-a'],
    ['dora', 'tenant-b'],
    ['teen', 'tenant-a'],
  ]) {
    accounts[name] = (
      await db.query(
        'INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES($1,$2,$3,$4) RETURNING *',
        [
          'acc_' + name,
          tenant,
          name,
          JSON.stringify({ name, bio: '公开简介' }),
        ],
      )
    ).rows[0];
  }
  const { alice, bob, carol, dora, teen } = accounts;
  const superadmin = { id: 'operator-root', role: 'superadmin' },
    dealer = { id: 'operator-a', role: 'admin', tenant_id: 'tenant-a' };
  const call = (
    account,
    path,
    method = 'GET',
    body = {},
    key = randomUUID(),
  ) => {
    const url = new URL(path, 'http://test');
    return product.handle({
      account,
      path: url.pathname,
      url,
      method,
      body,
      requestId: key,
    });
  };
  const admin = (
    actor,
    path,
    method = 'GET',
    body = {},
    key = randomUUID(),
  ) => {
    const url = new URL(path, 'http://test');
    return product.adminHandle({
      actor,
      path: '/admin/v1/product' + url.pathname,
      url,
      method,
      body,
      requestId: key,
    });
  };
  const fails = (promise, code) =>
    assert.rejects(promise, (error) => error.code === code, `Expected ${code}`);
  const completedTurn = (account, conversationId, requestId) =>
    db.query(
      `INSERT INTO generation_jobs(id,account_id,conversation_id,request_id,kind,fingerprint,input,status,result)
    VALUES($1,$2,$3,$4,'turn','synthetic-fixture','{}','completed','{}')`,
      ['job_' + randomUUID(), account.id, conversationId, requestId],
    );
  const friend = async (first, second) => {
    const request = await call(first, '/social/relations', 'POST', {
      target_id: second.id,
      kind: 'friend_request',
    });
    return call(second, '/social/friends/' + request.id + '/accept', 'POST');
  };
  const work = async (
    owner,
    name,
    visibility = 'public',
    rating = 'general',
  ) => {
    const workId = 'work_' + randomUUID(),
      pubId = 'pub_' + randomUUID();
    const content = {
      identity: '测试角色',
      opening: '你好',
      tags: ['测试'],
      categories: ['现代'],
    };
    await db.query(
      "INSERT INTO personal_works(id,account_id,kind,name,content) VALUES($1,$2,'character',$3,$4)",
      [workId, owner.id, name, JSON.stringify(content)],
    );
    await db.query(
      "INSERT INTO shared_works(id,account_id,source_work_id,kind,name,content,visibility,age_rating) VALUES($1,$2,$3,'character',$4,$5,$6,$7)",
      [
        pubId,
        owner.id,
        workId,
        name,
        JSON.stringify(content),
        visibility,
        rating,
      ],
    );
    return { workId, pubId, content };
  };
  const publicAlice = await work(alice, '公开角色'),
    privateAlice = await work(alice, '私人角色', 'private'),
    publicDora = await work(dora, '其他租户作品'),
    adult = await work(alice, '成年作品', 'public', 'adult');

  await t.test(
    'friend-only post authorization also protects detail comments and reactions',
    async () => {
      const pending = await call(alice, '/social/relations', 'POST', {
        target_id: bob.id,
        kind: 'friend_request',
      });
      await fails(
        call(carol, '/social/friends/' + pending.id + '/accept', 'POST'),
        'not_found',
      );
      await call(bob, '/social/friends/' + pending.id + '/accept', 'POST');
      const post = await call(alice, '/social/posts', 'POST', {
        text: '仅好友动态',
      });
      assert.ok(
        (await call(bob, '/social/posts')).items.some((x) => x.id === post.id),
      );
      assert.ok(
        !(await call(carol, '/social/posts')).items.some(
          (x) => x.id === post.id,
        ),
      );
      await fails(
        call(carol, `/social/posts/${post.id}/comments`, 'POST', {
          text: '越权评论',
        }),
        'not_found',
      );
      await fails(
        call(carol, `/social/posts/${post.id}/comments`),
        'not_found',
      );
      await call(bob, `/social/posts/${post.id}/comments`, 'POST', {
        text: '好友评论',
        mentions: [alice.id],
      });
      await call(bob, `/social/posts/${post.id}/like`, 'POST', { liked: true });
      await call(bob, `/social/posts/${post.id}/like`, 'POST', { liked: true });
      assert.equal(
        (await call(bob, '/social/posts')).items.find((x) => x.id === post.id)
          .like_count,
        1,
      );
    },
  );

  await t.test(
    'direct/group membership, monotonic messages and durable private events',
    async () => {
      const thread = await call(alice, '/social/threads', 'POST', {
        kind: 'direct',
        member_ids: [bob.id],
      });
      const repeat = await call(bob, '/social/threads', 'POST', {
        kind: 'direct',
        member_ids: [alice.id],
      });
      assert.equal(thread.id, repeat.id);
      await fails(
        call(carol, `/social/threads/${thread.id}/messages`),
        'not_found',
      );
      const key = randomUUID(),
        message = await call(
          alice,
          `/social/threads/${thread.id}/messages`,
          'POST',
          { text: '真实持久化私信' },
          key,
        );
      assert.equal(
        (
          await call(
            alice,
            `/social/threads/${thread.id}/messages`,
            'POST',
            { text: '真实持久化私信' },
            key,
          )
        ).id,
        message.id,
      );
      await fails(
        call(
          alice,
          `/social/threads/${thread.id}/messages`,
          'POST',
          { text: '不同内容' },
          key,
        ),
        'idempotency_conflict',
      );
      assert.equal(
        (await call(bob, `/social/threads/${thread.id}/messages`)).items.length,
        1,
      );
      await fails(
        call(bob, `/social/threads/${thread.id}/read`, 'POST', {
          through_seq: 999,
        }),
        'invalid_cursor',
      );
      await call(bob, `/social/threads/${thread.id}/read`, 'POST', {
        through_seq: message.seq,
      });
      const events = await call(bob, '/social/events?after=0&limit=100');
      assert.ok(
        events.items.some(
          (x) => x.kind === 'message' && x.resource_id === thread.id,
        ),
      );
      assert.ok(
        !(await call(carol, '/social/events')).items.some(
          (x) => x.resource_id === thread.id,
        ),
      );
      await call(bob, '/social/events/read', 'POST', {
        through_seq: events.next_cursor,
      });
      assert.equal(
        (await call(bob, '/social/events?after=' + events.next_cursor)).items
          .length,
        0,
      );
      await friend(alice, carol);
      const group = await call(alice, '/social/threads', 'POST', {
        kind: 'group',
        title: '测试群',
        member_ids: [bob.id, carol.id],
      });
      await fails(
        call(bob, `/social/threads/${group.id}/members`, 'PATCH', {
          remove: [carol.id],
        }),
        'permission_denied',
      );
      await call(alice, `/social/threads/${group.id}/members`, 'PATCH', {
        remove: [carol.id],
      });
      await fails(
        call(carol, `/social/threads/${group.id}/messages`, 'POST', {
          text: '已退群',
        }),
        'not_found',
      );
      await call(bob, '/social/relations', 'POST', {
        kind: 'block',
        target_id: alice.id,
      });
      await fails(
        call(alice, `/social/threads/${thread.id}/messages`, 'POST', {
          text: '被屏蔽后发送',
        }),
        'contact_unavailable',
      );
      const block = (await call(bob, '/social/relations')).items.find(
        (x) => x.kind === 'block',
      );
      await call(bob, '/social/relations/' + block.id, 'DELETE');
    },
  );

  await t.test(
    'private work collections, album ownership and seven-day browsing retention',
    async () => {
      const album = await call(alice, '/library/albums', 'POST', {
        name: '我的卡册',
      });
      await fails(
        call(bob, '/library/collections', 'POST', {
          work_id: privateAlice.workId,
        }),
        'not_found',
      );
      await fails(
        call(bob, '/library/collections', 'POST', {
          publication_id: publicAlice.pubId,
          album_id: album.id,
        }),
        'not_found',
      );
      const item = await call(alice, '/library/collections', 'POST', {
        work_id: privateAlice.workId,
        album_id: album.id,
      });
      await call(alice, `/library/albums/${album.id}`, 'DELETE');
      assert.equal(
        (await call(alice, '/library/collections')).items.find(
          (x) => x.id === item.id,
        ).album_id,
        null,
      );
      await call(alice, '/library/history', 'POST', {
        publication_id: publicAlice.pubId,
      });
      await db.query(
        "UPDATE product_history SET seen_at=now()-interval '8 days' WHERE account_id=$1",
        [alice.id],
      );
      assert.equal((await call(alice, '/library/history')).items.length, 0);
      await call(alice, '/library/history', 'POST', {
        publication_id: publicDora.pubId,
      });
      assert.equal((await call(alice, '/library/history')).items.length, 1);
      assert.equal(
        (
          await db.query(
            'SELECT count(*)::integer n FROM product_history WHERE account_id=$1',
            [alice.id],
          )
        ).rows[0].n,
        1,
      );
      const catalog = await call(
        alice,
        '/catalog/works?category=现代&tag=测试&sort=popular',
      );
      assert.ok(catalog.items.some((x) => x.id === publicAlice.pubId));
      assert.ok(!catalog.items.some((x) => x.id === privateAlice.pubId));
      await call(alice, `/catalog/works/${publicDora.pubId}/like`, 'POST', {
        liked: true,
      });
      const likedCatalog = await call(alice, '/catalog/works');
      assert.equal(likedCatalog.items.find(x => x.id === publicDora.pubId).liked, true);
      assert.equal((await call(dora, '/catalog/works')).items.find(x => x.id === publicDora.pubId).liked, false,
        'the feed must not expose another account\'s like state');
      const repeatedLike = await call(alice, `/catalog/works/${publicDora.pubId}/like`, 'POST', { liked: true });
      assert.equal(repeatedLike.count, likedCatalog.items.find(x => x.id === publicDora.pubId).like_count + 1);
      assert.ok(
        (await call(alice, '/library/likes')).items.some(
          (x) => x.id === publicDora.pubId,
        ),
      );
    },
  );

  await t.test(
    'legacy private card albums migrate once under concurrent requests',
    async () => {
      await db.query('UPDATE accounts SET preferences=$2 WHERE id=$1', [
        dora.id,
        JSON.stringify({
          library: {
            albums: [
              { id: 'legacy-album', name: '原卡册', description: '保留说明' },
            ],
            collections: [
              { contentId: publicDora.workId, albumId: 'legacy-album' },
              { contentId: privateAlice.workId, albumId: 'legacy-album' },
            ],
          },
        }),
      ]);
      const results = await Promise.all([
        call(dora, '/library/albums'),
        call(dora, '/library/collections'),
      ]);
      assert.equal(results[0].items.length, 1);
      assert.equal(results[1].items.length, 1);
      assert.equal(results[0].items[0].description, '保留说明');
      assert.equal(results[1].items[0].work_id, publicDora.workId);
      await call(dora, '/library/albums/' + results[0].items[0].id, 'DELETE');
      assert.equal((await call(dora, '/library/albums')).items.length, 0);
      assert.equal(
        (
          await db.query(
            "SELECT report->>'skipped' n FROM product_migrations WHERE account_id=$1 AND name='library-v1'",
            [dora.id],
          )
        ).rows[0].n,
        '1',
      );
    },
  );

  await t.test(
    'review snapshots preserve public version until approved; operators stay in tenant',
    async () => {
      const assetId = 'asset_' + randomUUID();
      await db.query(
        "INSERT INTO assets(id,account_id,object_key,status,width,height,bytes) VALUES($1,$2,$3,'ready',240,360,100)",
        [assetId, alice.id, 'webapp2-assets/' + assetId + '.webp'],
      );
      await db.transaction((c) => assets.grant(c, alice, assetId, 'upload', assetId));
      const result = await db.transaction((c) =>
        product.submitPublication(c, alice, {
          publication_id: publicAlice.pubId,
          work_id: publicAlice.workId,
          source_revision: 2,
          snapshot: {
            kind: 'character',
            name: '新版待审核',
            content: {
              identity: '新内容',
              imageId: assetId,
              configurationId: 'private-app-route',
            },
          },
          requested_visibility: 'public',
        }),
      );
      assert.equal(
        (
          await db.query('SELECT name FROM shared_works WHERE id=$1', [
            publicAlice.pubId,
          ])
        ).rows[0].name,
        '公开角色',
      );
      const pending = await admin(dealer, '/reviews/' + result.review_id);
      assert.equal(pending.snapshot.content.configurationId, undefined);
      assert.equal(pending.review_assets[assetId].width, 240);
      assert.match(pending.review_assets[assetId].url, /webapp2-assets/);
      await admin(
        dealer,
        '/reviews/' + result.review_id + '/decision',
        'POST',
        { status: 'approved', age_rating: 'general' },
      );
      assert.equal(
        (
          await db.query('SELECT name FROM shared_works WHERE id=$1', [
            publicAlice.pubId,
          ])
        ).rows[0].name,
        '新版待审核',
      );
      const other = await db.transaction((c) =>
        product.submitPublication(c, dora, {
          publication_id: publicDora.pubId,
          work_id: publicDora.workId,
          source_revision: 1,
          snapshot: { kind: 'character', name: '外租户新版', content: {} },
          requested_visibility: 'public',
        }),
      );
      await fails(
        admin(dealer, '/reviews/' + other.review_id + '/decision', 'POST', {
          status: 'approved',
        }),
        'not_found',
      );
      await admin(
        superadmin,
        '/reviews/' + other.review_id + '/decision',
        'POST',
        { status: 'rejected', reason: '需完善' },
      );
      assert.equal(
        (
          await db.query('SELECT name FROM shared_works WHERE id=$1', [
            publicDora.pubId,
          ])
        ).rows[0].name,
        '其他租户作品',
      );
      const published = await db.transaction((c) =>
        works.publish(c, alice, {
          work_id: privateAlice.workId,
          visibility: 'public',
        }),
      );
      assert.ok(published.review_id);
      assert.equal(published.visibility, 'private');
      await fails(
        db.transaction((c) => works.publicGet(c, bob, published.id)),
        'not_found',
      );
      await admin(
        dealer,
        '/reviews/' + published.review_id + '/decision',
        'POST',
        { status: 'approved', age_rating: 'general' },
      );
      const active = await db.transaction((c) =>
        works.publicGet(c, bob, published.id),
      );
      assert.equal(active.name, '私人角色');
      await db.query(
        'UPDATE personal_works SET name=$2,revision=revision+1 WHERE id=$1',
        [privateAlice.workId, '源文件已修改'],
      );
      const refreshed = await db.transaction((c) =>
        works.publicationUpdate(c, alice, published.id, {
          revision: active.revision,
          visibility: 'public',
          refresh_content: true,
        }),
      );
      assert.equal(
        (await db.transaction((c) => works.publicGet(c, bob, published.id)))
          .name,
        '私人角色',
      );
      await admin(
        dealer,
        '/reviews/' + refreshed.review_id + '/decision',
        'POST',
        { status: 'approved', age_rating: 'general' },
      );
      assert.equal(
        (await db.transaction((c) => works.publicGet(c, bob, published.id)))
          .name,
        '源文件已修改',
      );
    },
  );

  await t.test('三档可见性、拒绝 private 送审、历史过滤与撤回', async () => {
    for (const visibility of ['public', 'unlisted', 'private']) {
      const fixture = await work(alice, '可见性回归-' + visibility, 'private');
      const publication = await db.transaction(c => works.publish(c, alice, { work_id: fixture.workId, visibility }));
      await fails(db.transaction(c => works.publicGet(c, bob, publication.id)), 'not_found');
      if (visibility === 'private') {
        assert.equal(publication.review_id, undefined);
        assert.equal((await db.query('SELECT count(*)::int AS n FROM product_reviews WHERE publication_id=$1', [publication.id])).rows[0].n, 0);
        await assert.rejects(db.transaction(c => product.submitPublication(c, alice, {
          publication_id: publication.id, work_id: fixture.workId, requested_visibility: 'private',
          source_revision: 1, snapshot: { kind: 'character', name: '拒绝送审', content: fixture.content },
        })), error => error.code === 'invalid_visibility' && error.status === 400);
        const dirtyId = 'review_' + randomUUID();
        await db.query("INSERT INTO product_reviews(id,account_id,work_id,publication_id,source_revision,snapshot,requested_visibility) VALUES($1,$2,$3,$4,1,$5,'private')", [dirtyId, alice.id, fixture.workId, publication.id, JSON.stringify({ name: '历史 private 审核', content: {} })]);
        for (const actor of [superadmin, dealer]) {
          const listed = await admin(actor, '/reviews?status=pending&limit=100');
          assert.ok(!listed.items.some(row => row.id === dirtyId));
        }
        continue;
      }
      assert.equal((await admin(dealer, '/reviews/' + publication.review_id)).requested_visibility, visibility);
      await admin(dealer, '/reviews/' + publication.review_id + '/decision', 'POST', { status: 'approved', age_rating: 'general' });
      const approved = await db.transaction(c => works.publicGet(c, bob, publication.id));
      assert.equal(approved.visibility, visibility);
      const listing = await works.discovery(bob, { limit: 100, cursor: '' });
      assert.equal(listing.items.some(row => row.id === publication.id), visibility === 'public');
      const pending = await db.transaction(c => works.publicationUpdate(c, alice, publication.id, { revision: approved.revision, visibility, refresh_content: true }));
      await db.transaction(c => works.publicationUpdate(c, alice, publication.id, { revision: pending.revision, visibility: 'private' }));
      await fails(db.transaction(c => works.publicGet(c, bob, publication.id)), 'not_found');
      assert.ok(!(await works.discovery(bob, { limit: 100, cursor: '' })).items.some(row => row.id === publication.id));
      const cancelled = await admin(dealer, '/reviews?status=cancelled&limit=100');
      assert.ok(cancelled.items.some(row => row.id === pending.review_id && row.requested_visibility === visibility));
    }
  });

  await t.test(
    'six-digit PIN checks persist failures and youth mode is enforced on server',
    async () => {
      await fails(
        call(teen, '/safety', 'PATCH', {
          age: 17,
          youth_enabled: true,
          pin: '123',
        }),
        'invalid_pin',
      );
      const safe = await call(teen, '/safety', 'PATCH', {
        age: 17,
        pin: '314159',
      });
      assert.equal(safe.youth_enabled, true);
      assert.equal(safe.pin_set, true);
      assert.equal(safe.pin_hash, undefined);
      await fails(
        call(teen, '/social/posts', 'POST', { text: '不应发布' }),
        'youth_restricted',
      );
      await fails(call(teen, '/commerce/checkins', 'POST'), 'youth_restricted');
      const found = await call(teen, '/catalog/works');
      assert.ok(found.items.some((x) => x.id === publicAlice.pubId));
      assert.ok(!found.items.some((x) => x.id === adult.pubId));
      await fails(
        call(teen, `/catalog/works/${adult.pubId}/interaction`),
        'youth_restricted',
      );
      await fails(
        call(teen, '/library/collections', 'POST', {
          publication_id: adult.pubId,
        }),
        'youth_restricted',
      );
      for (let i = 0; i < 5; i++)
        await fails(
          call(teen, '/safety', 'PATCH', {
            youth_enabled: false,
            current_pin: '000000',
          }),
          'invalid_pin',
        );
      assert.equal(
        (
          await db.query(
            'SELECT attempts FROM product_safety WHERE account_id=$1',
            [teen.id],
          )
        ).rows[0].attempts,
        5,
      );
      await fails(
        call(teen, '/safety', 'PATCH', {
          youth_enabled: false,
          current_pin: '314159',
        }),
        'pin_locked',
      );
      await admin(dealer, '/accounts/' + alice.id, 'PATCH', {
        status: 'suspended', reason: '隔离回归停用',
      });
      await fails(call(alice, '/social/posts'), 'account_unavailable');
      await call(alice, '/support/tickets', 'POST', {
        subject: '停用申诉',
        text: '请检查',
      });
      await admin(dealer, '/accounts/' + alice.id, 'PATCH', {
        status: 'active',
      });
    },
  );

  await t.test(
    'orders and refunds commit with real ledger; duplicate payment never double-grants',
    async () => {
      const topup = await admin(dealer, '/catalog', 'POST', {
        name: '测试积分包',
        kind: 'credits',
        price: 0,
        config: { credits: 10_000_000 },
      });
      const order = await call(alice, '/commerce/orders', 'POST', {
        product_id: topup.id,
      });
      const paid = await Promise.all([
        call(alice, `/commerce/orders/${order.id}/pay-sandbox`, 'POST'),
        call(alice, `/commerce/orders/${order.id}/pay-sandbox`, 'POST'),
      ]);
      assert.ok(
        paid.every((x) => x.status === 'paid' && x.real_payment === false),
      );
      assert.equal(
        Number((await call(alice, '/commerce/wallet')).balance),
        10_000_000,
      );
      await fails(
        call(dora, '/commerce/orders', 'POST', { product_id: topup.id }),
        'not_found',
      );
      const member = await admin(dealer, '/catalog', 'POST', {
        name: '测试月卡',
        kind: 'membership',
        price: 2_000_000,
        config: { days: 30 },
      });
      const membershipOrder = await call(alice, '/commerce/orders', 'POST', {
        product_id: member.id,
      });
      await call(
        alice,
        `/commerce/orders/${membershipOrder.id}/pay-sandbox`,
        'POST',
      );
      assert.equal((await call(alice, '/commerce/memberships')).active, true);
      assert.equal(
        Number((await call(alice, '/commerce/wallet')).balance),
        8_000_000,
      );
      await call(
        alice,
        `/commerce/orders/${membershipOrder.id}/refund`,
        'POST',
      );
      await call(
        alice,
        `/commerce/orders/${membershipOrder.id}/refund`,
        'POST',
      );
      assert.equal(
        Number((await call(alice, '/commerce/wallet')).balance),
        10_000_000,
      );
      assert.equal((await call(alice, '/commerce/memberships')).active, false);
      const noMoneyOrder = await call(carol, '/commerce/orders', 'POST', {
        product_id: member.id,
      });
      await fails(
        call(carol, `/commerce/orders/${noMoneyOrder.id}/pay-sandbox`, 'POST'),
        'insufficient_balance',
      );
      assert.equal(
        (
          await db.query('SELECT status FROM product_orders WHERE id=$1', [
            noMoneyOrder.id,
          ])
        ).rows[0].status,
        'pending',
      );
      assert.equal(
        (await call(carol, '/commerce/memberships')).items.length,
        0,
      );
    },
  );

  await t.test(
    'CDK contention, daily reward, withdrawal rejection and staged activity claims are once-only',
    async () => {
      const cdk = await admin(dealer, '/cdk', 'POST', {
        amount: 3_000_000,
        max_uses: 1,
      });
      const attempts = await Promise.allSettled([
        call(bob, '/commerce/cdk/redeem', 'POST', { code: cdk.code }),
        call(carol, '/commerce/cdk/redeem', 'POST', { code: cdk.code }),
      ]);
      assert.equal(attempts.filter((x) => x.status === 'fulfilled').length, 1);
      assert.equal(
        attempts.filter(
          (x) => x.status === 'rejected' && x.reason.code === 'cdk_unavailable',
        ).length,
        1,
      );
      await Promise.all([
        call(alice, '/commerce/checkins', 'POST'),
        call(alice, '/commerce/checkins', 'POST'),
      ]);
      assert.equal(
        Number((await call(alice, '/commerce/wallet')).balance),
        11_000_000,
      );
      await fails(
        call(alice, '/commerce/withdrawals', 'POST', { amount: 1_000_000 }),
        'insufficient_earnings',
      );
      const creator = await call(alice, '/creator/applications', 'POST', {
        statement: '申请创作者分账',
      });
      await admin(dealer, '/creators/' + creator.id + '/decision', 'POST', {
        status: 'approved',
      });
      const creatorProduct = await admin(dealer, '/catalog', 'POST', {
        name: '创作者月卡',
        kind: 'membership',
        price: 2_000_000,
        config: { days: 30 },
        beneficiary_id: alice.id,
        share_bps: 5000,
      });
      const seedProduct = await admin(dealer, '/catalog', 'POST', {
        name: '购买测试积分',
        kind: 'credits',
        price: 0,
        config: { credits: 2_000_000 },
      });
      const seedOrder = await call(bob, '/commerce/orders', 'POST', {
        product_id: seedProduct.id,
      });
      await call(bob, `/commerce/orders/${seedOrder.id}/pay-sandbox`, 'POST');
      const creatorOrder = await call(bob, '/commerce/orders', 'POST', {
        product_id: creatorProduct.id,
      });
      await call(
        bob,
        `/commerce/orders/${creatorOrder.id}/pay-sandbox`,
        'POST',
      );
      const earning = (await call(alice, '/commerce/earnings')).items[0];
      assert.equal(Number(earning.amount), 1_000_000);
      await fails(
        admin(dealer, '/earnings/' + earning.id + '/settle', 'POST'),
        'settlement_not_ready',
      );
      await db.query(
        "UPDATE product_earnings SET available_at=now()-interval '1 second' WHERE id=$1",
        [earning.id],
      );
      await admin(dealer, '/earnings/' + earning.id + '/settle', 'POST');
      await admin(dealer, '/earnings/' + earning.id + '/settle', 'POST');
      assert.equal(
        Number((await call(alice, '/commerce/wallet')).balance),
        12_000_000,
      );
      await fails(
        call(bob, `/commerce/orders/${creatorOrder.id}/refund`, 'POST'),
        'refund_window_closed',
      );
      const withdrawal = await call(alice, '/commerce/withdrawals', 'POST', {
        amount: 1_000_000,
      });
      assert.equal(
        Number((await call(alice, '/commerce/wallet')).balance),
        11_000_000,
      );
      await admin(
        dealer,
        '/withdrawals/' + withdrawal.id + '/decision',
        'POST',
        { status: 'rejected', reason: '沙箱退回' },
      );
      assert.equal(
        Number((await call(alice, '/commerce/wallet')).balance),
        12_000_000,
      );
      const activity = await admin(dealer, '/activities', 'POST', {
        title: '测试活动',
        primary_reward: 2_000_000,
        secondary_reward: 4_000_000,
      });
      const participation = await call(
        alice,
        `/growth/activities/${activity.id}/join`,
        'POST',
        { evidence: '申请参加' },
      );
      await fails(
        call(alice, `/growth/activities/${activity.id}/claim`, 'POST', {
          stage: 'primary',
        }),
        'activity_review_pending',
      );
      await admin(
        dealer,
        '/participations/' + participation.id + '/decision',
        'POST',
        { status: 'approved' },
      );
      await call(alice, `/growth/activities/${activity.id}/claim`, 'POST', {
        stage: 'primary',
      });
      await call(alice, `/growth/activities/${activity.id}/claim`, 'POST', {
        stage: 'primary',
      });
      await fails(
        call(alice, `/growth/activities/${activity.id}/claim`, 'POST', {
          stage: 'secondary',
        }),
        'activity_incomplete',
      );
      const conversationId = 'conv_' + randomUUID(),
        turnRequestId = randomUUID();
      await db.query(
        "INSERT INTO conversations(id,account_id,title,kind,work_snapshot) VALUES($1,$2,'活动测试','character','{}')",
        [conversationId, alice.id],
      );
      await db.query(
        "INSERT INTO messages(id,conversation_id,seq,role,content,request_id) VALUES($1,$2,1,'assistant','完成对话',$3)",
        ['msg_' + randomUUID(), conversationId, turnRequestId],
      );
      await fails(
        call(alice, `/growth/activities/${activity.id}/claim`, 'POST', {
          stage: 'secondary',
        }),
        'activity_incomplete',
      );
      await completedTurn(alice, conversationId, turnRequestId);
      await call(alice, `/growth/activities/${activity.id}/claim`, 'POST', {
        stage: 'secondary',
      });
      await call(alice, `/growth/activities/${activity.id}/claim`, 'POST', {
        stage: 'secondary',
      });
      assert.equal(
        Number((await call(alice, '/commerce/wallet')).balance),
        18_000_000,
      );
      const invitation = await call(alice, '/growth/invite');
      await call(bob, '/growth/invite/bind', 'POST', { code: invitation.code });
      await fails(
        call(alice, '/growth/invite/bind', 'POST', {
          code: (await call(bob, '/growth/invite')).code,
        }),
        'invite_cycle',
      );
      assert.equal((await call(alice, '/growth/invite')).invited_count, 1);
    },
  );

  await t.test(
    'support is persistent, cross-tenant operations and overposting are rejected',
    async () => {
      const assetId = 'asset_' + randomUUID();
      await db.query(
        "INSERT INTO assets(id,account_id,object_key,status,width,height,bytes) VALUES($1,$2,$3,'ready',10,10,100)",
        [assetId, dora.id, 'fixture/support.png'],
      );
      await db.transaction((c) =>
        assets.grant(c, dora, assetId, 'upload', assetId),
      );
      await fails(
        call(alice, '/support/tickets', 'POST', {
          subject: '偷用图片',
          text: '无权限',
          attachments: [assetId],
        }),
        'asset_not_found',
      );
      const ticket = await call(dora, '/support/tickets', 'POST', {
        subject: '用户问题',
        text: '请处理',
        attachments: [assetId],
      });
      await fails(
        admin(dealer, '/tickets/' + ticket.id + '/messages', 'POST', {
          text: '越租户',
        }),
        'not_found',
      );
      await admin(superadmin, '/tickets/' + ticket.id + '/messages', 'POST', {
        text: '已收到',
      });
      const detail = await call(dora, '/support/tickets/' + ticket.id);
      assert.equal(detail.messages.length, 2);
      assert.equal(detail.status, 'answered');
      assert.deepEqual(detail.messages[0].attachments, [assetId]);
      await fails(
        admin(dealer, '/tickets/' + ticket.id + '/assets/' + assetId),
        'not_found',
      );
      assert.match(
        (
          await admin(
            superadmin,
            '/tickets/' + ticket.id + '/assets/' + assetId,
          )
        ).url,
        /^https:\/\/assets\.test\//,
      );
      await db.transaction((c) => assets.remove(c, dora, assetId, {}));
      assert.equal(
        (await db.query('SELECT status FROM assets WHERE id=$1', [assetId]))
          .rows[0].status,
        'ready',
      );
      await fails(call(alice, '/support/tickets/' + ticket.id), 'not_found');
      await fails(
        call(alice, '/social/posts', 'POST', {
          text: '不允许伪造',
          account_id: dora.id,
        }),
        'unknown_field',
      );
      assert.equal(
        await product.handle({
          account: alice,
          method: 'GET',
          path: '/not-owned-here',
        }),
        undefined,
      );
      assert.equal(
        (await call(alice, '/product/capabilities')).payments.real_payment,
        false,
      );
      assert.ok((await call(alice, '/commerce/ledger')).items.length >= 8);
    },
  );

  await t.test(
    'model price mutations are restricted and replayed without changing the revision twice',
    async () => {
      const body = {
        model: 'product-test-model',
        mode: 'per_success',
        enabled: true,
        unit_price: 100,
        max_charge: 100,
        revision: 0,
      };
      await fails(admin(dealer, '/prices', 'POST', body), 'permission_denied');
    },
  );

  // This separate model isolates the remaining original replay assertions from
  // the historical dealer-permission assertion that conflicts with old code.
  await t.test('price revisions and replay remain atomic independently of the baseline permission conflict', async () => {
      const body = {model:'product-test-replay-model',mode:'per_success',enabled:true,unit_price:100,max_charge:100,revision:0};
      const key = randomUUID(),
        first = await admin(superadmin, '/prices', 'POST', body, key);
      const repeated = await admin(superadmin, '/prices', 'POST', body, key);
      assert.equal(first.revision, repeated.revision);
      assert.equal(first.revision, 1);
      await fails(
        admin(superadmin, '/prices', 'POST', { ...body, unit_price: 101 }, key),
        'idempotency_conflict',
      );
      const prices = await admin(superadmin, '/prices');
      assert.equal(
        prices.items.find((x) => x.model === body.model).revision,
        1,
      );
    },
  );

  await t.test(
    'event sequence allocation cannot overtake an earlier uncommitted transaction',
    async () => {
      let releaseFirst, insertedFirst, startedSecond;
      const hold = new Promise((resolve) => {
        releaseFirst = resolve;
      });
      const inserted = new Promise((resolve) => {
        insertedFirst = resolve;
      });
      const started = new Promise((resolve) => {
        startedSecond = resolve;
      });
      const first = db.transaction(async (c) => {
        const seq = await product.event(c, bob.id, 'ordering_test', 'first');
        insertedFirst(seq);
        await hold;
        return seq;
      });
      const firstSeq = await inserted;
      let secondDone = false;
      const second = db.transaction(async (c) => {
        startedSecond();
        const seq = await product.event(c, bob.id, 'ordering_test', 'second');
        secondDone = true;
        return seq;
      });
      await started;
      try {
        const before = await call(
          bob,
          '/social/events?after=' + (Number(firstSeq) - 1),
        );
        assert.equal(
          before.items.filter((x) => x.kind === 'ordering_test').length,
          0,
        );
        assert.equal(secondDone, false);
      } finally {
        releaseFirst();
      }
      const [a, b] = await Promise.all([first, second]);
      const after = await call(bob, '/social/events?after=' + (Number(a) - 1));
      assert.deepEqual(
        after.items
          .filter((x) => x.kind === 'ordering_test')
          .map((x) => x.resource_id),
        ['first', 'second'],
      );
      assert.ok(Number(b) > Number(a));
    },
  );

  await t.test(
    'message and event pages start at the latest fifty, with independent category receipts',
    async () => {
      await friend(carol, dora);
      const thread = await call(carol, '/social/threads', 'POST', {
        kind: 'direct',
        member_ids: [dora.id],
      });
      for (let i = 1; i <= 65; i++)
        await call(carol, `/social/threads/${thread.id}/messages`, 'POST', {
          text: 'message ' + i,
        });
      const latest = await call(dora, `/social/threads/${thread.id}/messages`);
      assert.equal(latest.items.length, 50);
      assert.equal(latest.items[0].seq, 16);
      assert.equal(latest.items.at(-1).seq, 65);
      assert.equal(latest.before_cursor, 16);
      const older = await call(
        dora,
        `/social/threads/${thread.id}/messages?before=${latest.before_cursor}`,
      );
      assert.equal(older.items.length, 15);
      assert.equal(older.items[0].seq, 1);
      assert.equal(older.before_cursor, null);
      const delta = await call(
        dora,
        `/social/threads/${thread.id}/messages?after=63`,
      );
      assert.deepEqual(
        delta.items.map((x) => x.seq),
        [64, 65],
      );
      await fails(
        call(dora, `/social/threads/${thread.id}/messages?before=2147483648`),
        'invalid_amount',
      );
      await fails(
        call(dora, `/social/threads/${thread.id}/messages?before=60&after=0`),
        'invalid_pagination',
      );
      const summary = (await call(dora, '/social/threads')).items.find(
        (x) => x.id === thread.id,
      );
      assert.equal(summary.display_name, 'carol');
      assert.equal(summary.last_message, 'message 65');
      assert.equal(summary.unread_count, 65);
      assert.ok(summary.last_message_at);
      const events = await call(dora, '/social/events');
      assert.equal(events.items.length, 50);
      assert.ok(events.before_cursor);
      assert.ok(Number(events.items[0].seq) < Number(events.items.at(-1).seq));
      assert.ok(
        (
          await call(dora, '/social/events?before=' + events.before_cursor)
        ).items.every((x) => Number(x.seq) < Number(events.before_cursor)),
      );
      await call(dora, '/social/events/read', 'POST', {
        through_seq: events.next_cursor,
      });
      await db.transaction(async (c) => {
        await product.event(c, dora.id, 'like', 'new-like');
        await product.event(c, dora.id, 'comment', 'new-comment');
      });
      const likes = await call(dora, '/social/events?category=likes');
      assert.equal(likes.unread_count, 1);
      await call(dora, '/social/events/read', 'POST', {
        through_seq: likes.next_cursor,
        category: 'likes',
      });
      assert.equal(
        (await call(dora, '/social/events?category=likes')).unread_count,
        0,
      );
      assert.equal(
        (await call(dora, '/social/events?category=comments')).unread_count,
        1,
      );
      assert.equal((await call(dora, '/social/events')).unread_count, 1);
    },
  );

  await t.test(
    'invitation rewards freeze operator policy, never backfill and require a completed response',
    async () => {
      assert.equal((await admin(dealer, '/invite-policy')).enabled, false);
      await fails(
        admin(dealer, '/invite-policy', 'POST', {
          tenant_id: 'tenant-b',
          bind_reward: 10,
          enabled: true,
        }),
        'permission_denied',
      );
      await fails(
        admin(dealer, '/invite-policy?tenant_id=tenant-b'),
        'permission_denied',
      );
      const policyKey = randomUUID(),
        policy = { bind_reward: 100, conversation_reward: 200, enabled: true };
      const configured = await admin(
        dealer,
        '/invite-policy',
        'POST',
        policy,
        policyKey,
      );
      assert.equal(
        (await admin(dealer, '/invite-policy', 'POST', policy, policyKey))
          .revision,
        configured.revision,
      );
      const balance = Number((await call(alice, '/commerce/wallet')).balance);
      const invitation = await call(alice, '/growth/invite');
      await Promise.all([
        call(carol, '/growth/invite/bind', 'POST', { code: invitation.code }),
        call(carol, '/growth/invite/bind', 'POST', { code: invitation.code }),
      ]);
      assert.equal(
        Number((await call(alice, '/commerce/wallet')).balance),
        balance + 100,
      );
      await fails(
        call(alice, '/growth/invite/claim', 'POST', { account_id: bob.id }),
        'invite_reward_unavailable',
      );
      await fails(
        call(dora, '/growth/invite/claim', 'POST', { account_id: carol.id }),
        'not_found',
      );
      await fails(
        call(alice, '/growth/invite/claim', 'POST', { account_id: carol.id }),
        'invite_incomplete',
      );
      await admin(dealer, '/invite-policy', 'POST', {
        bind_reward: 1000,
        conversation_reward: 2000,
        enabled: true,
      });
      const conv = 'conv_' + randomUUID();
      await db.query(
        "INSERT INTO conversations(id,account_id,title,kind,work_snapshot) VALUES($1,$2,'invite fixture','character','{}')",
        [conv, carol.id],
      );
      await db.query(
        "INSERT INTO messages(id,conversation_id,seq,role,content) VALUES($1,$2,1,'assistant','opening does not qualify')",
        ['msg_' + randomUUID(), conv],
      );
      await fails(
        call(alice, '/growth/invite/claim', 'POST', { account_id: carol.id }),
        'invite_incomplete',
      );
      const turnRequestId = randomUUID();
      await db.query(
        "INSERT INTO messages(id,conversation_id,seq,role,content,request_id) VALUES($1,$2,2,'assistant','completed fixture',$3)",
        ['msg_' + randomUUID(), conv, turnRequestId],
      );
      await fails(
        call(alice, '/growth/invite/claim', 'POST', { account_id: carol.id }),
        'invite_incomplete',
      );
      await completedTurn(carol, conv, turnRequestId);
      const rewards = await Promise.all([
        call(alice, '/growth/invite/claim', 'POST', { account_id: carol.id }),
        call(alice, '/growth/invite/claim', 'POST', { account_id: carol.id }),
      ]);
      assert.equal(
        rewards.reduce((n, r) => n + r.awarded, 0),
        200,
      );
      assert.equal(
        Number((await call(alice, '/commerce/wallet')).balance),
        balance + 300,
      );
      const updated = await call(alice, '/growth/invite');
      assert.equal(
        updated.invitations.items.find((x) => x.account_id === carol.id)
          .reward_snapshot.conversation_reward,
        200,
      );
      assert.ok(
        updated.invitations.items.find((x) => x.account_id === carol.id)
          .conversation_claimed_at,
      );
    },
  );

  await t.test(
    'operator billing queries reuse the real ledger and cannot escape tenant scope',
    async () => {
      const model = 'billing-ledger-fixture';
      const price = await admin(superadmin, '/prices', 'POST', {
        model, mode:'per_success', enabled:true, unit_price:100, max_charge:100, revision:0,
      });
      assert.equal(price.revision,1);
      await db.query(
        `SELECT ${billingSchema}.reserve($1,$2,$3,'fixture',$4,12)`,
        [alice.tenant_id, alice.upstream_user_id, 'usage-fixture-a',model],
      );
      await db.query(`SELECT ${billingSchema}.finish($1,$2,$3,'success',20)`, [
        alice.tenant_id,
        alice.upstream_user_id,
        'usage-fixture-a',
      ]);
      const report = await admin(
        dealer,
        '/billing?account_id=' + alice.id + '&limit=1',
      );
      assert.equal(report.account.id, alice.id);
      assert.equal(
        report.wallet.balance,
        (await call(alice, '/commerce/wallet')).balance,
      );
      assert.equal(report.ledger.items.length, 1);
      assert.ok(report.ledger.next_cursor);
      assert.equal(report.executions.items[0].request_id, 'usage-fixture-a');
      assert.equal(Number(report.executions.items[0].charged), 100);
      assert.equal(report.executions.items[0].input_characters, '12');
      assert.equal(report.executions.items[0].fingerprint, undefined);
      const older = await admin(
        dealer,
        '/billing?account_id=' +
          alice.id +
          '&limit=1&cursor=' +
          report.ledger.next_cursor,
      );
      assert.notEqual(older.ledger.items[0].id, report.ledger.items[0].id);
      await fails(admin(dealer, '/billing?account_id=' + dora.id), 'not_found');
      assert.equal(
        (await admin(superadmin, '/billing?account_id=' + dora.id)).account.id,
        dora.id,
      );
    },
  );

  await t.test(
    'explicit deactivation deletes private content and replay copies but preserves other accounts and accounting',
    async () => {
      await fails(
        call(dora, '/account/deactivation', 'POST', { confirmation: 'no' }),
        'confirmation_required',
      );
      const conv = 'conv_' + randomUUID(),
        message = 'msg_' + randomUUID(),
        job = 'job_' + randomUUID();
      const copy = await db.transaction((c) =>
        works.copy(c, bob, publicDora.pubId, {}),
      );
      const copiesBefore = (
        await db.query(
          'SELECT * FROM personal_works WHERE account_id=$1 ORDER BY id',
          [bob.id],
        )
      ).rows;
      await billing.credit(dora, {
        operationId: 'deactivation-fixture',
        amount: 1000,
        reason: 'fixture',
      });
      const ledgerBefore = await billing.entries(dora);
      const creator = await call(dora, '/creator/applications', 'POST', {
        statement: 'deletion fixture creator',
      });
      await admin(superadmin, '/creators/' + creator.id + '/decision', 'POST', {
        status: 'approved',
      });
      const creatorProduct = await admin(superadmin, '/catalog', 'POST', {
        name: 'creator deletion fixture',
        kind: 'decoration',
        price: 100,
        config: { slot: 'theme', value: 'deletion-fixture' },
        beneficiary_id: dora.id,
        share_bps: 5000,
      });
      const unpaid = await call(alice, '/commerce/orders', 'POST', {
        product_id: creatorProduct.id,
      });
      const privateAsset = 'asset_' + randomUUID();
      await db.query(
        "INSERT INTO assets(id,account_id,object_key,status,width,height,bytes) VALUES($1,$2,$3,'ready',10,10,100)",
        [privateAsset, dora.id, 'fixture/private-delete.png'],
      );
      await db.transaction((c) =>
        assets.grant(c, dora, privateAsset, 'upload', privateAsset),
      );
      await db.query(
        "INSERT INTO conversations(id,account_id,title,kind,work_snapshot) VALUES($1,$2,'private','character','{}')",
        [conv, dora.id],
      );
      await db.query(
        "INSERT INTO messages(id,conversation_id,seq,role,content) VALUES($1,$2,1,'user','private message')",
        [message, conv],
      );
      await db.query(
        "INSERT INTO conversation_memories(id,conversation_id,text) VALUES($1,$2,'private memory')",
        ['mem_' + randomUUID(), conv],
      );
      await db.query(
        "INSERT INTO conversation_summaries(conversation_id,text) VALUES($1,'private summary')",
        [conv],
      );
      await db.query(
        'INSERT INTO conversation_states(conversation_id,data) VALUES($1,$2)',
        [conv, JSON.stringify({ secret: true })],
      );
      await db.query(
        "INSERT INTO conversation_saves(id,conversation_id,name,snapshot) VALUES($1,$2,'private save','{}')",
        ['save_' + randomUUID(), conv],
      );
      await db.query(
        "INSERT INTO account_profiles(id,account_id,category,fact,status) VALUES($1,$2,'private','private fact','confirmed')",
        ['profile_' + randomUUID(), dora.id],
      );
      await db.query(
        "INSERT INTO personas(id,account_id,name,description) VALUES($1,$2,'private','private persona')",
        ['persona_' + randomUUID(), dora.id],
      );
      await db.query(
        "INSERT INTO migration_snapshots(account_id,source,source_digest,snapshot) VALUES($1,'fixture','fixture','{}')",
        [dora.id],
      );
      await db.query(
        "INSERT INTO generation_jobs(id,account_id,conversation_id,request_id,kind,fingerprint,input,status) VALUES($1,$2,$3,$4,'turn','fixture','{}','pending')",
        [job, dora.id, conv, randomUUID()],
      );
      await fails(
        call(dora, '/account/deactivation', 'POST', { confirmation: 'DELETE' }),
        'account_busy',
      );
      assert.equal(
        (
          await db.query(
            'SELECT count(*)::int n FROM conversations WHERE id=$1',
            [conv],
          )
        ).rows[0].n,
        1,
      );
      await db.query(
        "UPDATE generation_jobs SET status='completed',result='{}' WHERE id=$1",
        [job],
      );
      const automaticClose = 'job_' + randomUUID();
      await db.query(
        `INSERT INTO generation_jobs(id,account_id,conversation_id,request_id,kind,fingerprint,input,status,not_before)
          VALUES($1,$2,$3,$4,'close','fixture','{"automatic":true}','running',now()+interval '2 minutes')`,
        [automaticClose, dora.id, conv, randomUUID()],
      );
      await fails(
        call(dora, '/account/deactivation', 'POST', { confirmation: 'DELETE' }),
        'account_busy',
      );
      await db.query(
        "UPDATE generation_jobs SET status='pending',input='{}' WHERE id=$1",
        [automaticClose],
      );
      await fails(
        call(dora, '/account/deactivation', 'POST', { confirmation: 'DELETE' }),
        'account_busy',
      );
      await db.query(
        `UPDATE generation_jobs SET input='{"automatic":true}' WHERE id=$1`,
        [automaticClose],
      );
      const deactivateKey = randomUUID();
      const result = await call(
        dora,
        '/account/deactivation',
        'POST',
        {
          confirmation: 'DELETE',
        },
        deactivateKey,
      );
      assert.equal(result.status, 'deactivated');
      assert.equal(result.private_data_deleted, true);
      assert.equal(result.accounting_retained, true);
      assert.deepEqual(
        await call(
          dora,
          '/account/deactivation',
          'POST',
          { confirmation: 'DELETE' },
          deactivateKey,
        ),
        result,
      );
      for (const table of [
        'conversations',
        'personal_works',
        'generation_jobs',
        'personas',
        'account_profiles',
        'migration_snapshots',
      ])
        assert.equal(
          (
            await db.query(
              `SELECT count(*)::int n FROM ${table} WHERE account_id=$1`,
              [dora.id],
            )
          ).rows[0].n,
          0,
          table,
        );
      for (const table of [
        'messages',
        'conversation_memories',
        'conversation_summaries',
        'conversation_states',
        'conversation_saves',
      ])
        assert.equal(
          (
            await db.query(
              `SELECT count(*)::int n FROM ${table} WHERE conversation_id=$1`,
              [conv],
            )
          ).rows[0].n,
          0,
          table,
        );
      assert.equal(
        (
          await db.query(
            'SELECT count(*)::int n FROM idempotency WHERE account_id=$1',
            [dora.id],
          )
        ).rows[0].n,
        1,
      );
      assert.deepEqual(
        (
          await db.query(
            'SELECT * FROM personal_works WHERE account_id=$1 ORDER BY id',
            [bob.id],
          )
        ).rows,
        copiesBefore,
      );
      assert.ok(copiesBefore.find((x) => x.id === copy.id));
      assert.deepEqual(await billing.entries(dora), ledgerBefore);
      await fails(
        call(alice, `/commerce/orders/${unpaid.id}/pay-sandbox`, 'POST'),
        'not_found',
      );
      assert.ok(
        !(await call(alice, '/commerce/catalog')).items.some(
          (x) => x.id === creatorProduct.id,
        ),
      );
      assert.equal(
        (
          await db.query('SELECT 1 FROM product_earnings WHERE account_id=$1', [
            dora.id,
          ])
        ).rows.length,
        0,
      );
      assert.equal(
        (
          await db.query(
            'SELECT count(*)::int n FROM asset_references WHERE asset_id=$1',
            [privateAsset],
          )
        ).rows[0].n,
        0,
      );
      assert.ok(
        (
          await db.query(
            "SELECT 1 FROM asset_references WHERE account_id=$1 AND kind='support'",
            [dora.id],
          )
        ).rows.length,
      );
      await fails(call(dora, '/social/posts'), 'account_unavailable');
      await fails(
        call(dora, '/safety', 'PATCH', { age: 21 }),
        'account_unavailable',
      );
      assert.ok(
        !(await call(alice, '/catalog/works')).items.some(
          (x) => x.id === publicDora.pubId,
        ),
      );
      assert.ok(
        (await db.query('SELECT id FROM accounts WHERE id=$1', [dora.id])).rows
          .length,
      );
    },
  );
});
