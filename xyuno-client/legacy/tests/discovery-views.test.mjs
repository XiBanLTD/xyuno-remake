import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { build } from 'esbuild';
import { parse, compileScript } from '@vue/compiler-sfc';
import * as Vue from 'vue';

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const settle = async () => {
  await Vue.nextTick();
  await new Promise((resolve) => setImmediate(resolve));
  await Vue.nextTick();
};
const renderer = Vue.createRenderer({
  createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
  setText() {}, setElementText() {}, parentNode: () => null, nextSibling: () => null,
  insert() {}, remove() {}, patchProp() {},
});
const exports = [
  'app', 'navigate', 'back', 'notify', 'openSession', 'toggleCollection',
  'businessClient', 'copyPublication', 'persist', 'reloadBusinessData',
  'exportWorkspace', 'summarizeSession', 'ensureSessionMemories', 'deleteMask',
  'report', 'restorePageScroll', 'sendMessage', 'uid', 'replaceRoute', 'removeSession',
];
let fixtureNumber = 0;
async function mountView(t, filename, fixture, props = {}) {
  const previous = new Map();
  for (const [name, value] of Object.entries({
    document: { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible', documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {} } } },
    window: { addEventListener() {}, removeEventListener() {}, innerHeight: 844, matchMedia: () => ({ matches: false }) },
    IntersectionObserver: class { observe() {} disconnect() {} unobserve() {} },
    requestAnimationFrame: fn => setTimeout(fn,0), cancelAnimationFrame: clearTimeout,
  })) {
    previous.set(name,Object.getOwnPropertyDescriptor(globalThis,name));
    Object.defineProperty(globalThis,name,{configurable:true,writable:true,value});
  }
  const key = '__discoveryFixture' + ++fixtureNumber;
  globalThis[key] = fixture;
  globalThis.__discoveryVue = Vue;
  const path = new URL('../src/views/' + filename, import.meta.url).pathname;
  const { descriptor } = parse(await readFile(path, 'utf8'));
  const compiled = compileScript(descriptor, { id: key, genDefaultAs: 'component' });
  const output = await build({
    stdin: { contents: compiled.content + '\nexport default component;', loader: 'ts', resolveDir: dirname(path) },
    bundle: true, write: false, format: 'esm', platform: 'browser',
    plugins: [{
      name: 'component-fixture',
      setup(plugin) {
        plugin.onResolve({ filter: /^vue$/ }, () => ({ path: 'vue', namespace: 'fixture' }));
        plugin.onResolve({ filter: /\/store$/ }, () => ({ path: 'store', namespace: 'fixture' }));
        plugin.onResolve({ filter: /^@lucide\/vue$/ }, () => ({ path: 'icons', namespace: 'fixture' }));
        plugin.onResolve({ filter: /\.(vue|css)$/ }, () => ({ path: 'stub', namespace: 'fixture' }));
        plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
          contents: path === 'vue'
            ? 'export const {' + ['effectScope', 'reactive', 'computed', 'ref', 'shallowRef', 'watch', 'nextTick', 'onMounted', 'onBeforeUnmount', 'defineComponent'].join(',') + '} = globalThis.__discoveryVue;'
            : path === 'store'
              ? 'export const {' + exports.join(',') + '} = globalThis[' + JSON.stringify(key) + '];'
              : path === 'icons'
                ? 'export const ArrowUpRight={},Camera={},Download={},Plus={},Trash2={},ArrowLeft={},ArrowRight={},BookOpen={},Bookmark={},Check={},ChevronRight={},Feather={},Flag={},MessageCircle={},Pencil={},UserRound={};'
                : 'export default {};',
          loader: 'js',
        }));
      },
    }],
  });
  const component = (await import('data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].text).toString('base64'))).default;
  component.render = () => null;
  const app = renderer.createApp(component, props);
  app.mount({});
  t.after(() => { app.unmount(); delete globalThis[key]; for(const [name,descriptor] of previous) { if(descriptor)Object.defineProperty(globalThis,name,descriptor);else delete globalThis[name]; } });
  return app._instance.setupState;
}
function fixture() {
  const calls = { copies: [], sessions: [], navigations: [], notifications: [] };
  const app = Vue.reactive({
    key: 'account-a', businessMode: true, busy: false, authenticated: true,
    route: { page: 'cardDetail', id: 'pub-one', tab: 'public' },
    drafts: {},
    data: { roles: [], stories: [], collections: [], sessions: [], profile: {}, preferences: {}, drafts: {} },
  });
  const publication = (id) => ({ id, name: id, kind: 'character', content: { identity: '馆员', tags: [] } });
  let client = { read: async (path) => path.endsWith('/view') ? { publication: publication(path.split('/').at(-2)), interaction: { counts: {}, liked: false } } : publication(path.split('/').at(-1)), list: async () => [], works: new Map() };
  return {
    app, calls,
    get client() { return client; }, set client(value) { client = value; },
    businessClient: () => client,
    navigate: (route) => calls.navigations.push(route), back() {},
    notify: (message) => calls.notifications.push(message),
    openSession: async (...args) => { calls.sessions.push(args); return { id: 'session-one', kind: args[1] }; },
    copyPublication: async (id) => { calls.copies.push(id); return { id: 'copy-one', kind: 'character' }; },
    toggleCollection: async () => {}, persist: async () => {}, reloadBusinessData: async () => {},
    report() {}, restorePageScroll() {}, sendMessage: async () => {},
    uid: () => 'fixture-id', replaceRoute: (route) => calls.navigations.push(route), removeSession: async () => {},
  };
}

test('detail start deduplicates clicks, preserves accepted same-account work and ignores late navigation', async (t) => {
  const f = fixture(), pending = deferred();
  f.copyPublication = async (id) => { f.calls.copies.push(id); return pending.promise; };
  const view = await mountView(t, 'ContentView.vue', f);
  await settle();
  const first = view.start();
  await view.start();
  assert.deepEqual(f.calls.copies, ['pub-one']);
  f.app.route.id = 'pub-two';
  await settle();
  pending.resolve({ id: 'copy-one', kind: 'character' });
  await first;
  assert.equal(f.calls.sessions.length, 1, 'same-account accepted work completes without pulling navigation back');
  assert.equal(f.calls.navigations.length, 0);
  assert.equal(view.starting, false);

  const failure = deferred();
  // The fixture export is stable, so change the underlying pending operation.
  pending.promise = failure.promise;
  const oldOwner = view.start();
  f.app.key = 'account-b';
  await settle();
  failure.reject(new Error('Old account error'));
  await oldOwner;
  assert.equal(view.error, '');
  assert.equal(f.calls.sessions.length, 1, 'an account switch must not create another session');
});

test('publication waits for existing publication state and does not continue after leaving the detail', async (t) => {
  const f = fixture(), listing = deferred(), saving = deferred();
  f.app.route.tab = undefined;
  f.app.route.id = 'role-one';
  f.app.data.roles.push({ id: 'role-one', name: '角色', identity: '馆员', tags: [], version: 1 });
  let writes = 0, saves = 0;
  f.client = {
    works: new Map([['role-one', { id: 'work-one' }]]),
    read: async () => ({ items: [], next_cursor: null }),
    list: () => listing.promise,
    work: () => ({ id: 'work-one' }),
    preparePublication: async () => {},
    write: async () => { writes++; return {}; },
  };
  f.persist = async () => { saves++; await saving.promise; };
  const view = await mountView(t, 'ContentView.vue', f);
  await view.publish();
  assert.equal(saves, 0, 'must read existing publication before enabling publish');
  listing.resolve([]);
  await settle();
  const publishing = view.publish();
  await view.publish();
  assert.equal(saves, 1, 'a second click must not start another publication');
  f.app.route.id = 'another-role';
  await settle();
  saving.resolve();
  await publishing;
  assert.equal(writes, 0, 'obsolete detail action must not publish after navigation');
  assert.equal(f.calls.notifications.length, 0);
});

test('public detail resumes an owned snapshot while preserving existing chat history', async (t) => {
  const f = fixture();
  f.client = {
    ...f.client,
    // Business rows keep the source publication id. The frontend map key is
    // the client id when present and the server id otherwise.
    works: new Map([
      ['work-existing', {
        id: 'work-existing',
        kind: 'character',
        source_publication_id: 'pub-one',
      }],
    ]),
  };
  const view = await mountView(t, 'ContentView.vue', f);
  await settle();
  await view.start();
  assert.deepEqual(f.calls.copies, [], 'ordinary chat reuses the existing owned snapshot');
  assert.deepEqual(f.calls.sessions, [['work-existing', 'role', false]]);
  assert.ok(f.client.works.has('work-existing'), 'existing saved snapshots remain intact');
});

test('feed browsing stays passive; first send is serialized and account switches discard late copies', async (t) => {
  const f = fixture(), copied = deferred(), sent = [];
  f.app.route = { page: 'homeCore' };
  f.client.read = async path => ({ items: path.startsWith('/catalog/') ? [
    { id: 'pub-one', kind: 'character', name: '馆员', content: { tags: [], opening: '你好' } },
  ] : [], next_cursor: null });
  f.copyPublication = async id => { f.calls.copies.push(id); return copied.promise; };
  f.sendMessage = async (session, text) => sent.push({ id: session.id, text });
  const view = await mountView(t, 'ExploreView.vue', f, { family: 'feed' });
  await settle();
  assert.deepEqual(f.calls.copies, []);
  assert.deepEqual(f.calls.sessions, []);
  const entry = view.feed[0];
  await view.startInline(entry);
  assert.deepEqual(f.calls.sessions, [], 'an empty composer must not create a session');
  view.firstDrafts[entry.id] = '你好，今天有什么推荐？';
  const sending = view.startInline(entry);
  await view.startInline(entry);
  assert.deepEqual(f.calls.copies, ['pub-one']);
  copied.resolve({ id: 'copy-one', kind: 'character' });
  await sending;
  assert.deepEqual(sent, [{ id: 'session-one', text: '你好，今天有什么推荐？' }]);
  assert.equal(view.firstDrafts[entry.id], undefined);
  assert.equal(f.app.drafts['session-one'], '');
  const late = deferred();
  copied.promise = late.promise;
  view.firstDrafts[entry.id] = '不要发给下一个账号';
  const switched = view.startInline(entry);
  f.app.key = 'account-b';
  await settle();
  late.resolve({ id: 'copy-other', kind: 'character' });
  await switched;
  assert.equal(sent.length, 1);
  assert.equal(f.calls.sessions.length, 1);
});

test('feed cumulative likes serialize taps, roll back failed optimism, and reject late account responses', async (t) => {
  const f = fixture(), pending = deferred(), calls = [];
  f.app.route = { page: 'homeCore' };
  f.client.read = async path => ({ items: path.startsWith('/catalog/') ? [
    { id: 'pub-one', kind: 'character', name: '馆员', like_count: 4, liked: false, content: { tags: [] } },
  ] : [], next_cursor: null });
  f.client.write = async (...args) => { calls.push(args); return pending.promise; };
  const view = await mountView(t, 'ExploreView.vue', f, { family: 'feed' });
  await settle();
  const entry = view.feed[0];
  const liking = view.likeEntry(entry);
  const second = view.likeEntry(entry);
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(entry.liked, true);
  assert.equal(entry.likeCount, 6);
  pending.reject(new Error('网络暂不可用'));
  await Promise.all([liking,second]);
  assert.equal(calls.length, 2);
  assert.equal(entry.liked, false);
  assert.equal(view.cardErrors[entry.id], '网络暂不可用');
  const retry = deferred(); pending.promise = retry.promise;
  const retried = view.likeEntry(entry);
  retry.resolve({ liked: true, count: 5, own_count: 1 });
  await retried;
  assert.equal(entry.liked, true);
  assert.equal(entry.likeCount, 5);
  const late = deferred(); pending.promise = late.promise;
  const switched = view.likeEntry(entry);
  f.app.key = 'account-b'; await settle();
  late.resolve({ liked: false, count: 4 }); await switched;
  assert.equal(view.feed[0].liked, false);
  assert.equal(view.feed[0].likeCount, 4);
});

test('discovery displays pages incrementally, retries the failed cursor, deduplicates and rejects stale account responses', async (t) => {
  const f = fixture(), pending = [], requests = [];
  f.app.route = { page: 'discover' };
  f.client.read = (path) => {
    if (path.startsWith('/library/') || path.startsWith('/social/') || path.startsWith('/catalog/tags')) return Promise.resolve({ items: [], next_cursor: null });
    requests.push(path);
    const page = deferred(); pending.push(page); return page.promise;
  };
  const row = (id) => ({ id, kind: 'character', name: '同名角色', updated_at: '2026-10-14', content: { tags: ['书店'] } });
  const view = await mountView(t, 'ExploreView.vue', f, { family: 'discovery' });
  await settle();
  pending[0].resolve({ items: [row('pub-b'), row('pub-a')], next_cursor: 'pub-b' });
  await settle();
  assert.equal(view.publicWorks.length, 2, 'first page must be usable before the full list completes');
  // v1023 loads one cursor page at a time; the sentinel/explicit action owns
  // the next request instead of fetching the entire catalogue in a loop.
  assert.equal(view.discoveryLoading, false);
  const next = view.loadDiscovery();
  await settle();
  pending[1].reject(new Error('Temporary listing failure'));
  await next;
  await settle();
  assert.equal(view.discoveryLoading, false);
  assert.match(view.discoveryError, /Temporary/);
  const retry = view.loadDiscovery();
  await settle();
  assert.match(requests[2], /cursor=pub-b/);
  pending[2].resolve({ items: [row('pub-b'), row('pub-c')], next_cursor: null });
  await retry;
  assert.deepEqual(view.filtered.map((r) => r.id).sort(), ['pub-a', 'pub-b', 'pub-c'], 'recommendations shuffle each page but never duplicate an item');
  view.query = ' 同名角色 ';
  assert.equal(view.filtered.length, 3, 'search should trim surrounding whitespace');

  f.app.route.page = 'novelSquare';
  await settle();
  const obsolete = pending.at(-1);
  f.app.key = 'account-b';
  await settle();
  pending.at(-1).resolve({ items: [row('current-owner')], next_cursor: null });
  await settle();
  obsolete.resolve({ items: [row('obsolete-owner')], next_cursor: null });
  await settle();
  assert.deepEqual(view.publicWorks.map((r) => r.id), ['current-owner']);
  assert.equal(view.discoveryLoading, false);
});


test('profile edits keep the saved profile when persistence fails and commit on retry', async t => {
  const f = fixture();
  f.app.route = { page: 'editProfile' };
  f.app.data.profile = { name: '旧昵称', bio: '初始简介' };
  let rejectSave = true;
  f.persist = async () => {
    if (rejectSave) throw new Error('保存失败');
  };
  const view = await mountView(t, 'PersonalView.vue', f);
  view.name = '新昵称';
  view.bio = '更新简介';
  await view.saveProfile();
  assert.equal(f.app.data.profile.name, '旧昵称');
  assert.equal(view.name, '新昵称');
  rejectSave = false;
  await view.saveProfile();
  assert.equal(f.app.data.profile.name, '新昵称');
  assert.equal(f.app.data.profile.bio, '更新简介');
  assert.equal(f.calls.notifications.at(-1), '资料已保存。');
});
