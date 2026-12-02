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
