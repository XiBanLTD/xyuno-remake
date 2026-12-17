// @vitest-environment jsdom
import { createMemoryHistory, createRouter } from '@tanstack/react-router';
import { expect, test } from 'vitest';
import { router } from '@/app/router';
test.each(['publications', 'accounts'])('举报工单进入%s后可返回原单', async module => {
  const history = createMemoryHistory({ initialEntries: ['/work-orders?source=report&record=report-order'] });
  const app = createRouter({ routeTree: router.routeTree, history });
  await app.load();
  await app.navigate({ to: '/$module', params: {module}, search:{record:'target',tenant_id:'tenant',work_order_id:'report-order'} });
  expect(app.state.matches.at(-1)?.search).toMatchObject({record:'target',tenant_id:'tenant',work_order_id:'report-order'});
  await app.navigate({ to:'/$module',params:{module:'work-orders'},search:{source:'report',record:'report-order'} });
  expect(app.state.matches.at(-1)?.search).toMatchObject({source:'report',record:'report-order'});
});
