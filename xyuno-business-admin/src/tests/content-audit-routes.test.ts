// @vitest-environment jsdom
import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { expect, test } from "vitest";
import { modules } from "@/app/navigation";
import { router } from "@/app/router";
test.each([["card-audits", "card"], ["conversation-audits", "conversation"]])("旧入口 %s 保留记录深链并进入对应页签", async (module, tab) => {
  const app = createRouter({ routeTree: router.routeTree, history: createMemoryHistory({ initialEntries: ["/"] }) });
  await app.load();
  await app.navigate({ to: "/$module", params: { module }, search: { record_id: "r1", tenant_id: "t1" } });
  expect(app.state.location.pathname).toBe("/content-audits");
  expect(app.state.location.search).toMatchObject({ record_id: "r1", tenant_id: "t1", tab });
  expect(modules.filter(item => ["content-audits", "card-audits", "conversation-audits"].includes(item.id)).map(item => item.title)).toEqual(["用户内容审计"]);
});

test("页签查询保留刷新及历史导航选择", async () => {
  const history = createMemoryHistory({ initialEntries: ["/content-audits?tab=conversation"] });
  const app = createRouter({ routeTree: router.routeTree, history });
  await app.load();
  expect(app.state.location.search.tab).toBe("conversation");
  await app.navigate({ to: "/$module", params: { module: "content-audits" }, search: { tab: "card" } });
  expect(app.state.location.search.tab).toBe("card");
  history.back();
  await app.load();
  expect(app.state.location.search.tab).toBe("conversation");
  history.forward();
  await app.load();
  expect(app.state.location.search.tab).toBe("card");
});

test('审计复核往返筛选与工单定位在真实路由及刷新中保留', async () => {
  const search = {tab:'risk',audit_record_id:'audit-09',audit_return_tab:'conversation',audit_q:'中文',audit_risk:'R4',audit_size:'20',audit_page:'3',audit_linked:'true',risk_page:'2',risk_review_id:'review-09',risk_return_id:'review-09'};
  const app = createRouter({routeTree:router.routeTree,history:createMemoryHistory({initialEntries:['/']})});
  await app.load();
  await app.navigate({to:'/$module',params:{module:'content-audits'},search});
  expect(app.state.matches.at(-1)?.search).toMatchObject(search);
  const refreshed = createRouter({routeTree:router.routeTree,history:createMemoryHistory({initialEntries:[app.history.location.href]})});
  await refreshed.load();
  expect(refreshed.state.matches.at(-1)?.search).toMatchObject(search);
});

import { preserveLoginDestination } from '@/app/login-destination';
test.each(['user-safety','accounts','content-audits'])('画像处置审计 %s 深链和刷新保持白名单', async module => {
 const search={account_id:'acct-full',record:'acct-full',tenant_id:'tenant-full',risk_review_id:'review-full',audit_record_id:'audit-full',start_date:'2026-10-01',end_date:'2026-10-02',tab:'risk',record_id:'audit-full'};
 const app=createRouter({routeTree:router.routeTree,history:createMemoryHistory({initialEntries:['/']})});await app.load();
 await app.navigate({to:'/$module',params:{module},search});
 expect(app.state.location.pathname).toBe('/'+module);expect(app.state.matches.at(-1)?.search).toMatchObject(search);
 const refresh=createRouter({routeTree:router.routeTree,history:createMemoryHistory({initialEntries:[app.history.location.href]})});await refresh.load();expect(refresh.state.matches.at(-1)?.search).toMatchObject(search);
 expect(preserveLoginDestination('v1','/'+module,search)).toBe(true);expect(preserveLoginDestination('v0','/'+module,search)).toBe(false);
});
