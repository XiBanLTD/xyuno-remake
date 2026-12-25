import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import {createXinyuzhouServer} from '../../src/runtime/server.js';
const createAppServer=options=>createXinyuzhouServer({config:{postgres:options.postgres,upstream:options.upstream,management:options.management,credentialFile:options.credentialFile,legacyMode:'none'},schema:options.businessSchema,inference:options.inference,assetStorage:null});
import { Database } from '../../src/runtime/legacy-database.js';
import {temporaryPostgres} from '../helpers/postgres.mjs';

const listen = (server) =>
  new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve(`http://127.0.0.1:${server.address().port}`),
    ),
  );
const close = async (server) => {
  clearInterval(server.business?.product.dashboardSampler);
  await new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  await server.businessClosed;
};

test('v45 actual HTTP API and social WebSocket preserve SK scope, review and youth policy', async (t) => {
  const suffix = randomUUID().replaceAll('-', ''),
    schema = 'product_http_' + suffix,
    billingSchema = `${schema.slice(0, 54)}_billing`;
  const postgres=temporaryPostgres();
  const db = new Database(postgres.config, schema),
    directory = mkdtempSync(join(tmpdir(), 'product-http-'));
  const tokens = {
    'sk-product-alice': ['tenant-a', 'alice'],
    'sk-product-alice-2': ['tenant-a', 'alice'],
    'sk-product-bob': ['tenant-a', 'bob'],
    'sk-product-carol': ['tenant-b', 'carol'],
    'sk-product-reader': ['tenant-a', 'reader'],
    'sk-product-teen': ['tenant-a', 'teen'],
  };
  const revoked = new Set();
  const fixture = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const token = (req.headers.authorization || '').slice(7);
    const reply = (data, status = 200) => {
      res.writeHead(status);
      res.end(JSON.stringify(data));
    };
    if (req.url === '/api/bootstrap') {
      if (token === 'mk-product-super')
        return reply({
          principal: { id: 'operator-root', role: 'superadmin' },
        });
      if (token === 'mk-product-dealer')
        return reply({ principal: { id: 'tenant-a', role: 'admin' } });
      return reply({}, 401);
    }
    const identity = tokens[token];
    if (!identity || revoked.has(token)) return reply({}, 401);
    if (req.url === '/gateway/v1/identity')
      return reply({
        tenant_id: identity[0],
        user_id: identity[1],
        application_id: 'app-fixture', token_id: token,
        scopes: token.endsWith('reader')
          ? ['history:read']
          : ['history:read', 'history:write', 'chat:text'],
      });
    if (req.url === '/gateway/v1/configurations')
      return reply({
        default: 'test',
        data: [{ id: 'test', available: true, application_characters: 0 }],
      });
    if (req.url === '/gateway/v1/capabilities') return reply({ text: true });
    if (req.url === '/gateway/v1/webapp/consent')
      return reply({ accepted: true, version: 'test' });
    if (req.url === '/internal/v1/execution-policy')
      return reply({
        configuration_id: 'test',
        application_id: 'test',
        policy_hash: 'test',
        messages: [],
      });
    return reply({});
  });
  const upstream = await listen(fixture),
    sockets = [];
  const credentialFile=join(directory,'fixture.token');
  writeFileSync(credentialFile,'a'.repeat(64),{mode:0o600});
  const options = {
    credentialFile,
    upstream,
    management: upstream,
    postgres: postgres.config,
    businessSchema: schema,
    database: join(directory, 'workspace.sqlite'),
    inference: {
      budget: async () => ({
        budget: 12000,
        promptBudget: 9100,
        inputBudget: 2900,
        applicationCharacters: 0,
      }),
      generate: async () => ({
        text: '测试回复',
        finish_reason: 'stop',
        request_id: randomUUID(),
      }),
      cancel: async () => {},
    },
  };
  let server = createAppServer(options),
    base = await listen(server);
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    await close(server);
    await close(fixture);
    assert.match(schema, /^product_http_[a-f0-9]{32}$/);
    await db.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await db.pool.query(`DROP SCHEMA IF EXISTS "${billingSchema}" CASCADE`);
    await db.close();
    postgres.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const request = async (
    token,
    path,
    method = 'GET',
    body,
    expected = 200,
    key = randomUUID(),
  ) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        Origin: base,
        'Idempotency-Key': key,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(
      response.status,
      expected,
      `${method} ${path}: ${JSON.stringify(result)}`,
    );
    return result;
  };
  const user = (token, path, method = 'GET', body, expected = 200, key) =>
    request(token, '/api/v1' + path, method, body, expected, key);
  const admin = (
    path,
    body,
    token = 'mk-product-super',
    method = body === undefined ? 'GET' : 'POST',
    expected = 200,
  ) => request(token, '/admin/v1/product' + path, method, body, expected);
  const openSocket = async (token, after = 0) => {
    const socket = new WebSocket(
      base.replace(/^http/, 'ws') + '/api/v1/social/ws',
      'xinban.social.v1',
      { origin: base },
    );
    sockets.push(socket);
    const received = [],
      waiters = [];
    socket.on('message', (data) => {
      const event = JSON.parse(data.toString());
      received.push(event);
      for (const waiter of [...waiters])
        if (waiter.predicate(event)) {
          waiters.splice(waiters.indexOf(waiter), 1);
          clearTimeout(waiter.timer);
          waiter.resolve(event);
        }
    });
    const waitFor = (predicate, timeout = 5000) => {
      const prior = received.find(predicate);
      if (prior) return Promise.resolve(prior);
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, timer: null };
        waiter.timer = setTimeout(() => {
          waiters.splice(waiters.indexOf(waiter), 1);
          reject(new Error('WebSocket event timed out'));
        }, timeout);
        waiters.push(waiter);
      });
    };
    await new Promise((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    socket.send(
      JSON.stringify({
        type: 'authenticate',
        api_key: token,
        after_seq: after,
      }),
    );
    return { socket, waitFor, received };
  };
  const aliceToken = 'sk-product-alice',
    bobToken = 'sk-product-bob',
    carolToken = 'sk-product-carol',
    teenToken = 'sk-product-teen';
  const alice = await user(aliceToken, '/me'),
    bob = await user(bobToken, '/me'),
    carol = await user(carolToken, '/me');
  assert.equal(
    (await user('sk-product-alice-2', '/me')).account_id,
    alice.account_id,
  );

  await t.test('suspension still blocks cached mutation results after read-check deduplication', async () => {
    const key = randomUUID(), body = {name:'权限回放检查'};
    const album = await user(aliceToken, '/library/albums', 'POST', body, 200, key);
    assert.equal((await user(aliceToken, '/library/albums', 'POST', body, 200, key)).id, album.id);
    await db.query("UPDATE accounts SET product_status='suspended' WHERE id=$1", [alice.account_id]);
    try {
      await user(aliceToken, '/library/albums', 'POST', body, 403, key);
      await user(aliceToken, '/library/albums', 'GET', undefined, 403);
    } finally {
      await db.query("UPDATE accounts SET product_status='active' WHERE id=$1", [alice.account_id]);
    }
  });

  await t.test(
    'route authorization and account switching cannot expose another account resources',
    async () => {
      const album = await user(aliceToken, '/library/albums', 'POST', {
        name: '真实HTTP卡册',
      });
      assert.ok(
        (await user('sk-product-alice-2', '/library/albums')).items.some(
          (x) => x.id === album.id,
        ),
      );
      assert.equal((await user(bobToken, '/library/albums')).items.length, 0);
      await user(bobToken, '/library/albums/' + album.id, 'DELETE', {}, 404);
      await user(
        'sk-product-reader',
        '/social/posts',
        'POST',
        { text: '越权限' },
        403,
      );
      await user('sk-product-invalid', '/social/users', 'GET', undefined, 401);
      await admin('/overview', undefined, aliceToken, 'GET', 401);
      assert.equal(
        (await user(aliceToken, '/product/capabilities')).payments.real_payment,
        false,
      );
    },
  );

  let publication;
  await t.test(
    'legacy publish/discovery/copy endpoints cannot bypass immutable manual review',
    async () => {
      const work = await user(aliceToken, '/works', 'POST', {
        kind: 'character',
        name: 'HTTP角色',
        content: { identity: '测试角色', opening: '你好' },
      });
      publication = await user(aliceToken, '/publications', 'POST', {
        work_id: work.id,
        visibility: 'public',
      });
      assert.ok(publication.review_id);
      assert.equal((await user(bobToken, '/discovery/works')).items.length, 0);
      await user(
        bobToken,
        '/discovery/works/' + publication.id,
        'GET',
        undefined,
        404,
      );
      await user(
        bobToken,
        '/discovery/works/' + publication.id + '/copies',
        'POST',
        {},
        404,
      );
      await admin(
        '/reviews/' + publication.review_id + '/decision',
        { status: 'approved', age_rating: 'general' },
        'mk-product-dealer',
      );
      const active = await user(bobToken, '/discovery/works/' + publication.id);
      assert.equal(active.name, 'HTTP角色');
      const updated = await user(aliceToken, '/works/' + work.id, 'PATCH', {
        revision: work.revision,
        name: 'HTTP角色新版',
        content: work.content,
      });
      const pending = await user(
        aliceToken,
        '/publications/' + publication.id,
        'PATCH',
        {
          revision: active.revision,
          visibility: 'public',
          refresh_content: true,
        },
      );
      assert.equal(
        (await user(bobToken, '/discovery/works/' + publication.id)).name,
        'HTTP角色',
      );
      await admin('/reviews/' + pending.review_id + '/decision', {
        status: 'rejected',
        reason: '测试拒绝新版',
      });
      assert.equal(
        (await user(bobToken, '/discovery/works/' + publication.id)).name,
        'HTTP角色',
      );
      const foreign = await user(carolToken, '/creator/applications', 'POST', {
        statement: '另租户申请',
      });
      await admin(
        '/creators/' + foreign.id + '/decision',
        { status: 'approved' },
        'mk-product-dealer',
        'POST',
        404,
      );
      assert.ok(
        (
          await user(bobToken, '/catalog/works?author_id=' + alice.account_id)
        ).items.some((x) => x.id === publication.id),
      );
      assert.equal(updated.name, 'HTTP角色新版');
    },
  );

  await t.test(
    'durable social WebSocket uses its own cursor, authenticates once and survives reconnect',
    async () => {
      const follow = await user(aliceToken, '/social/relations', 'POST', {
        target_id: bob.account_id,
        kind: 'friend_request',
      });
      await user(
        bobToken,
        '/social/friends/' + follow.id + '/accept',
        'POST',
        {},
      );
      const thread = await user(aliceToken, '/social/threads', 'POST', {
        kind: 'direct',
        member_ids: [bob.account_id],
      });
      const connected = await openSocket(bobToken);
      await connected.waitFor((x) => x.type === 'session.ready');
      const message = await user(
        aliceToken,
        '/social/threads/' + thread.id + '/messages',
        'POST',
        { text: '跨HTTP和WS投递' },
      );
      const event = await connected.waitFor(
        (x) =>
          x.type === 'social.event' && x.payload?.message_id === message.id,
      );
      assert.equal(event.resource_id, thread.id);
      assert.ok(Number(event.seq) > 0);
      const outsiders = await user(carolToken, '/social/events');
      assert.ok(!outsiders.items.some((x) => x.resource_id === thread.id));
      await user(
        carolToken,
        '/social/threads/' + thread.id + '/messages',
        'GET',
        undefined,
        404,
      );
      connected.socket.close();
      const nextMessage = await user(
        aliceToken,
        '/social/threads/' + thread.id + '/messages',
        'POST',
        { text: '断线后的事件' },
      );
      const resumed = await openSocket(bobToken, Number(event.seq));
      await resumed.waitFor((x) => x.type === 'session.ready');
      await resumed.waitFor(
        (x) =>
          x.type === 'social.event' && x.payload?.message_id === nextMessage.id,
      );
      assert.ok(
        !resumed.received.some((x) => x.payload?.message_id === message.id),
      );
      const closeCode = new Promise((resolve) =>
        resumed.socket.once('close', resolve),
      );
      resumed.socket.send(
        JSON.stringify({
          type: 'authenticate',
          api_key: carolToken,
          after_seq: 0,
        }),
      );
      assert.equal(await closeCode, 1008);
      const invalid = await openSocket('sk-product-invalid');
      assert.equal(
        await new Promise((resolve) => invalid.socket.once('close', resolve)),
        1008,
      );
    },
  );

  await t.test(
    'server youth guard applies to legacy story creation and direct public detail access',
    async () => {
      await user(teenToken, '/me');
      const story = await user(teenToken, '/works', 'POST', {
        kind: 'story',
        name: '私人故事',
        content: { prompt: '推进故事' },
      });
      await user(teenToken, '/safety', 'PATCH', {
        age: 16,
        pin: '135790',
        youth_enabled: true,
      });
      await user(
        teenToken,
        '/conversations',
        'POST',
        { work_id: story.id },
        403,
      );
      await user(
        teenToken,
        '/publications',
        'POST',
        { work_id: story.id, visibility: 'public' },
        403,
      );
      const card = await user(aliceToken, '/works', 'POST', {
        kind: 'character',
        name: '成人标签作品',
        content: {},
      });
      const adult = await user(aliceToken, '/publications', 'POST', {
        work_id: card.id,
        visibility: 'public',
      });
      await admin('/reviews/' + adult.review_id + '/decision', {
        status: 'approved',
        age_rating: 'adult',
      });
      await user(
        teenToken,
        '/discovery/works/' + adult.id,
        'GET',
        undefined,
        403,
      );
      await user(
        teenToken,
        '/catalog/works/' + adult.id + '/interaction',
        'GET',
        undefined,
        403,
      );
      await user(
        teenToken,
        '/library/collections',
        'POST',
        { publication_id: adult.id },
        403,
      );
      const safe = await user(teenToken, '/discovery/works');
      assert.ok(safe.items.some((x) => x.id === publication.id));
      assert.ok(!safe.items.some((x) => x.id === adult.id));
    },
  );

  await t.test(
    'operator sandbox accounting and server restart preserve actual saved state',
    async () => {
      const product = await admin('/catalog', {
        name: 'HTTP沙箱积分包',
        kind: 'credits',
        price: 0,
        config: { credits: 3_000_000 },
        tenant_id: 'tenant-a',
      });
      const order = await user(aliceToken, '/commerce/orders', 'POST', {
        product_id: product.id,
      });
      await user(
        aliceToken,
        '/commerce/orders/' + order.id + '/pay-sandbox',
        'POST',
        {},
      );
      assert.equal(
        Number((await user(aliceToken, '/commerce/wallet')).balance),
        3_000_000,
      );
      const ticket = await user(aliceToken, '/support/tickets', 'POST', {
        subject: '重启持久化检查',
        text: '保存后重启仍然存在',
      });
      for (const socket of sockets) socket.terminate();
      await close(server);
      server = createAppServer(options);
      base = await listen(server);
      assert.equal(
        (await user('sk-product-alice-2', '/support/tickets/' + ticket.id))
          .subject,
        '重启持久化检查',
      );
      assert.equal(
        Number((await user('sk-product-alice-2', '/commerce/wallet')).balance),
        3_000_000,
      );
      revoked.add(aliceToken);
      await user(aliceToken, '/commerce/wallet', 'GET', undefined, 401);
      assert.equal(
        Number((await user('sk-product-alice-2', '/commerce/wallet')).balance),
        3_000_000,
      );
    },
  );

  await t.test(
    'operator prices, scoped billing and invitation rewards are reachable through real HTTP routes',
    async () => {
      const activeAlice = 'sk-product-alice-2';
      const price = {
        model: 'http-free-fixture',
        mode: 'free',
        enabled: true,
        revision: 0,
      };
      const priceKey = randomUUID();
      const first = await request(
        'mk-product-super',
        '/admin/v1/product/prices',
        'POST',
        price,
        200,
        priceKey,
      );
      assert.equal(
        (
          await request(
            'mk-product-super',
            '/admin/v1/product/prices',
            'POST',
            price,
            200,
            priceKey,
          )
        ).revision,
        first.revision,
      );
      await admin('/prices', price, 'mk-product-dealer', 'POST', 403);
    },
  );

  // Keep the historical permission assertion above intact, and independently run
  // the remaining integration assertions when that baseline conflict fails.
  await t.test('scoped billing and invitation rewards complete through Express and durable tasks', async () => {
      const activeAlice = 'sk-product-alice-2';
      await admin(
        '/billing?account_id=' + carol.account_id,
        undefined,
        'mk-product-dealer',
        'GET',
        404,
      );
      assert.equal(
        (
          await admin(
            '/billing?account_id=' + alice.account_id,
            undefined,
            'mk-product-dealer',
          )
        ).wallet.balance,
        3_000_000,
      );
      await admin(
        '/invite-policy',
        { bind_reward: 11, conversation_reward: 22, enabled: true },
        'mk-product-dealer',
      );
      const invite = await user(activeAlice, '/growth/invite');
      await user(bobToken, '/growth/invite/bind', 'POST', {
        code: invite.code,
      });
      await user(
        activeAlice,
        '/growth/invite/claim',
        'POST',
        { account_id: bob.account_id },
        409,
      );
      const card = await user(bobToken, '/works', 'POST', {
        kind: 'character',
        name: 'Invitation generation fixture',
        content: { identity: 'reply briefly' },
      });
      const conversation = await user(bobToken, '/conversations', 'POST', {
        work_id: card.id,
      });
      let task = await user(
        bobToken,
        `/conversations/${conversation.id}/turns`,
        'POST',
        { expected_revision: conversation.revision, input: { text: 'hello' } },
        202,
      );
      const deadline = Date.now() + 8000;
      while (
        ['pending', 'running'].includes(task.status) &&
        Date.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 30));
        task = await user(bobToken, '/tasks/' + task.id);
      }
      assert.equal(task.status, 'completed', JSON.stringify(task.error));
      assert.equal(
        (
          await user(activeAlice, '/growth/invite/claim', 'POST', {
            account_id: bob.account_id,
          })
        ).awarded,
        22,
      );
      assert.equal(
        (
          await user(activeAlice, '/growth/invite/claim', 'POST', {
            account_id: bob.account_id,
          })
        ).awarded,
        0,
      );
      const report = await admin(
        '/billing?account_id=' + alice.account_id,
        undefined,
        'mk-product-dealer',
      );
      assert.equal(report.wallet.balance, 3_000_033);
      assert.equal(
        report.ledger.items.filter((x) => x.reason === 'invite_reward').length,
        2,
      );
    },
  );

  await t.test(
    'self-deactivation removes private drafts while operator audit remains accessible',
    async () => {
      const draft = await user(carolToken, '/works', 'POST', {
        kind: 'character',
        name: 'private deletion fixture',
        content: { identity: 'private draft' },
      });
      const deletionKey = randomUUID();
      const result = await user(
        carolToken,
        '/account/deactivation',
        'POST',
        {
          confirmation: 'DELETE',
        },
        200,
        deletionKey,
      );
      assert.equal(result.private_data_deleted, true);
      assert.deepEqual(
        await user(
          carolToken,
          '/account/deactivation',
          'POST',
          { confirmation: 'DELETE' },
          200,
          deletionKey,
        ),
        result,
      );
      await user(carolToken, '/works', 'GET', undefined, 403);
      assert.equal(
        (await db.query('SELECT 1 FROM personal_works WHERE id=$1', [draft.id]))
          .rows.length,
        0,
      );
      assert.equal(
        (await admin('/billing?account_id=' + carol.account_id)).account.id,
        carol.account_id,
      );
    },
  );
});
