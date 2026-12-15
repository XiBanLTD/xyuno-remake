// @vitest-environment jsdom
import { createMemoryHistory, createRouter } from '@tanstack/react-router';
import { expect, test } from 'vitest';
import { router } from '@/app/router';
test.each(['handled', 'reviewed'])('昨日 %s 下钻经真实路由和浏览器历史保留操作日期', async queue => {
  const history = createMemoryHistory({ initialEntries: ['/'] });
  const app = createRouter({ routeTree: router.routeTree, history });
  await app.load();
  const search = { queue, activity_date: '2026-12-14' };
  await app.navigate({ to: '/$module', params: { module: 'work-orders' }, search });
  expect(app.state.matches.at(-1)?.search).toMatchObject(search);
  await app.navigate({ to: '/$module', params: { module: 'work-orders' }, search: { ...search, record: 'order-1' } });
  history.back(); await app.load();
  expect(app.state.matches.at(-1)?.search).toMatchObject(search);
  expect(app.state.matches.at(-1)?.search.record).toBeUndefined();
  history.forward(); await app.load();
  expect(app.state.matches.at(-1)?.search).toMatchObject({ ...search, record: 'order-1' });
});

test('工作台选择 replace 当前条目，下钻返回恢复，独立进入使用默认', async () => {
  const history = createMemoryHistory({ initialEntries: ['/'] });
  const app = createRouter({ routeTree: router.routeTree, history });
  await app.load();
  const selection = { wb_queue: 'available', wb_trend: 'custom', wb_from: '2026-12-01', wb_to: '2026-12-10' };
  await app.navigate({ to: '/', replace: true, search: selection });
  expect(history.length).toBe(1);
  await app.navigate({ to: '/$module', params: { module: 'work-orders' }, search: { queue: 'handled', activity_date: '2026-12-14' } });
  expect(app.state.matches.at(-1)?.search.activity_date).toBe('2026-12-14');
  history.back(); await app.load();
  expect(app.state.matches.at(-1)?.search).toMatchObject(selection);
  await app.navigate({ to: '/', search: {} });
  expect(app.state.matches.at(-1)?.search.wb_queue).toBeUndefined();
  expect(app.state.matches.at(-1)?.search.wb_trend).toBeUndefined();
});
