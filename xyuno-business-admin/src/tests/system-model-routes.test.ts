// @vitest-environment jsdom
import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { expect, test } from "vitest";
import { modules } from "@/app/navigation";
import { router } from "@/app/router";

test.each(["model-usage", "prices"])("旧入口 /%s 保留筛选并进入系统模型", async module => {
  const app = createRouter({
    routeTree: router.routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await app.load();
  const search = { model: "qwen3.7-plus", channel: "lingxin", date_from: "2026-11-17" };
  await app.navigate({ to: "/$module", params: { module }, search });
  expect(app.state.location.pathname).toBe("/system-models");
  expect(app.state.location.search).toMatchObject(search);
  expect(modules.filter(item => ["system-models", "model-usage", "prices"].includes(item.id)).map(item => item.title)).toEqual(["系统模型"]);
});
