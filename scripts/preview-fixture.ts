/** Isolated visual QA only. Never used by the normal startup script. */
import { spawn } from "node:child_process";
import { endpointFixture } from "../../xyuno-backend/services/xinyuzhou-api/dist/tests/helpers/endpoint-fixture.mjs";
import { createXinyuzhouServer } from "../../xyuno-backend/services/xinyuzhou-api/dist/src/runtime/server.js";
const cleanup: (() => Promise<void>)[] = [];
const f = await endpointFixture(
  { after: (fn: () => Promise<void>) => cleanup.push(fn) },
  "admin_visual",
  {
    config: {
      emailAuth: {
        appId: "pa_fixture",
        legalVersion: "test",
        publicOrigin: "http://127.0.0.1",
        mailer: async () => ({ requestId: "fixture" }),
        provision: async () => {
          throw Error("unused");
        },
      },
    },
  },
);
const user = (method: string, path: string, body?: unknown) =>
  f.call(method, "/api/v1" + path, body);
const admin = (method: string, path: string, body?: unknown) =>
  f.call(method, "/admin/v1/product" + path, body, { actor: "root" });
await f.account("alice");
await f.account("bob");
await user("POST", "/creator/applications", {
  statement: "希望分享角色与故事创作",
});
await user("POST", "/support/tickets", {
  subject: "作品发布咨询",
  text: "请帮忙确认作品审核进度。",
});
for (const name of ["雨夜旅人", "星海之约"]) {
  const work = await user("POST", "/works", {
    kind: "character",
    name,
    content: {
      identity: "一位远行的旅行者",
      personality: "细心、勇敢",
      introduction: "从雨夜开始的旅程",
      opening: "你好，愿意一起出发吗？",
      tags: ["冒险"],
    },
  });
  await user("POST", "/creator/reviews", {
    work_id: work.id,
    visibility: "public",
  });
}
await admin("POST", "/catalog", {
  name: "月度会员",
  kind: "membership",
  price: 1000000,
  config: { days: 30, label: "月度权益" },
});
await admin("POST", "/activities", {
  title: "创作者邀请计划",
  description: "欢迎分享你的故事",
  primary_reward: 1000000,
  secondary_reward: 2000000,
});
const server = createXinyuzhouServer({
  config: f.config,
  schema: f.db.schema,
  role: "business-admin",
  assetStorage: f.storage,
});
await server.business.ready;
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const vite = spawn(
  "npm",
  ["run", "dev", "--", "--port", "5183", "--strictPort"],
  {
    cwd: new URL("..", import.meta.url),
    env: {
      ...process.env,
      VITE_ADMIN_AUTH_MODE: "legacy",
      BUSINESS_ADMIN_API_TARGET: "http://127.0.0.1:" + server.address().port,
    },
    stdio: "inherit",
  },
);
console.log(
  "Isolated visual QA: http://127.0.0.1:5183 ; fixture credential mk-root-fixture",
);
await new Promise((resolve) => {
  process.once("SIGTERM", resolve);
  process.once("SIGINT", resolve);
  vite.once("exit", resolve);
});
vite.kill("SIGTERM");
await server.shutdown();
for (const close of cleanup.reverse()) await close();
