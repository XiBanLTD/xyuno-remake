# xyuno-client（已冻结，仅作追溯）

> 2026-12-29 方向变更：用户决定玩家端以 V4 `apps/player-web` 与 `packages/web-shared` 为基线，复制进 remake 新目录 `xyuno-player-web/`，改接 v1 Client（[差距清单第 7 节决定 1](../docs/V4_FEATURES_ON_V1_GAP_20261229.md#7-用户决定)）。本目录的 React 用户端与 `legacy/` 保持暂停、冻结，不再开发，也不作为新玩家端的基线，只供追溯旧实现。下面 12-07 及更早的说明保留原文。

> 2026-12-07 最新范围纠正：只替换旧 webapp2 管理后台，普通用户浏览、创作、对话页面继续沿用旧版。React 用户端仍暂停，legacy 代码保留；本轮不迁移或恢复用户前台开发。旧用户页面仅作为新管理端提交/展示和跨端 E2E 的联调依赖。此前“用户端必须纳入新实现”的说明已撤回；本次未改代码或运行接入测试。

> 用户已纠正本轮范围为业务管理。此用户端方向属于误扩范围，已暂停实施与验收，保留现有文件供追溯。当前任务见[业务管理端计划](../xyuno-business-admin/PLAN.md)。2026-12-02 已关闭本地假登录和演示数据入口；运行页面显示真实服务尚未接入的空态。

React + TypeScript + Vite 用户前端，直接复用工作区管理端的共享列表／表格、Dialog、Drawer、表单和主题。当前真实用户服务尚未接入，历史前端与本地假数据交互不作为可用业务功能。分阶段范围和页面动作见[当前计划](../docs/CLIENT_MIGRATION_PLAN.md)。

原 Vue 迁入代码保留在 `legacy/` 供对照；[历史记录](../docs/CLIENT_MIGRATION_VUE_20261120.md)中的旧构建和测试结果不代表当前 React 工程验收。

## 运行

从工作区内安装依赖；本工程依赖兄弟目录的共享组件和协议，不能只复制本目录后期待独立运行。

```sh
cd /Users/markqin/xb-project/xyuno-remake/xyuno-client
npm ci
npm run dev
```

访问 `http://127.0.0.1:18083/webapp2/`。现阶段不需要启动后端、数据库、网关或 worker。Vite 不配置真实业务 API 代理。

不再提供演示账号、浏览器本地注册或假数据业务操作。启动成功仅表示前端可访问，不代表真实登录、作品或个人资料已接入。历史范围见[阶段清单](../docs/CLIENT_MIGRATION_PLAN.md)，其中旧假数据验收不代表当前入口行为。

## 检查

```sh
npm run typecheck
npm run build
npm test
```

`build` 包含 TypeScript 检查与 Vite 打包，产物为 `dist/`。只运行与本轮前端有关的检查；实际通过结果、截图及未完成动作记录在[当前计划](../docs/CLIENT_MIGRATION_PLAN.md)。本轮没有部署。

## 管理联动

业务后台的 `VITE_CLIENT_APP_URL` 可指向本前端的 `/webapp2/` 地址，但当前入口仅显示未接入空态，不能读取真实作品或执行用户业务。管理员令牌不传给用户端。

服务后台「测试客户端」仍使用独立的网关测试页 `apps/gateway/client/`。其运行方式见[服务管理端说明](../xyuno-service-admin/README.md)。
