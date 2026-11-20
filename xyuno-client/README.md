# xyuno-client（本轮已暂停）

> 用户已纠正本轮范围为业务管理。此用户端方向属于误扩范围，已暂停实施与验收，保留现有文件供追溯。当前任务见[业务管理端计划](../xyuno-business-admin/PLAN.md)。下文是暂停前的说明。

React + TypeScript + Vite 用户前端，直接复用工作区管理端的共享列表／表格、Dialog、Drawer、表单和主题。当前按用户要求先完成**前端功能与本地假数据交互**，后端接入后置。分阶段范围和页面动作见[当前计划](../docs/CLIENT_MIGRATION_PLAN.md)。

原 Vue 迁入代码保留在 `legacy/` 供对照；[历史记录](../docs/CLIENT_MIGRATION_VUE_20261120.md)中的旧构建和测试结果不代表当前 React 工程验收。

## 运行

从工作区内安装依赖；本工程依赖兄弟目录的共享组件和协议，不能只复制本目录后期待独立运行。

```sh
cd /Users/markqin/xb-project/xyuno-remake/xyuno-client
npm ci
npm run dev
```

访问 `http://127.0.0.1:18083/webapp2/`。现阶段不需要启动后端、数据库、网关或 worker。Vite 不配置真实业务 API 代理。

初始演示账号：`demo@example.com`，演示口令：`Demo123456`。仅使用演示资料和口令；注册、登录、找回、个人资料和作品操作只影响本浏览器的本地演示数据，不会创建真实账号或发送邮件。数据持久化到 localStorage，刷新保留；退出与不同演示账号的私人资料分别处理。

## 当前范围

- 登录／退出／注册／找回及个人资料、面具／自设、画像、偏好。
- 我的创作列表、角色／故事编辑、草稿保存、送审／撤回。
- 发现卡片、搜索筛选、排序分页、作品详情、收藏与复制。
- 业务后台作品 hash 深链接与独立管理端入口。

以上按[阶段清单](../docs/CLIENT_MIGRATION_PLAN.md)逐项实施和验收；页面存在不等于全部动作完成。发现保留卡片布局，记录列表和弹窗使用现有统一组件。送审保留为待审核，不伪造真实审核通过。

## 检查

```sh
npm run typecheck
npm run build
npm test
```

`build` 包含 TypeScript 检查与 Vite 打包，产物为 `dist/`。只运行与本轮前端有关的检查；实际通过结果、截图及未完成动作记录在[当前计划](../docs/CLIENT_MIGRATION_PLAN.md)。本轮没有部署。

## 管理联动

业务后台的 `VITE_CLIENT_APP_URL` 可指向本前端的 `/webapp2/` 地址。角色与故事深链接保留 `#cardDetail`／`#novelDetail`、`id` 和 `tab=public`；当前只查本地演示作品，未知真实 id 应显示未找到，不能假称已经读取后端数据。管理员令牌不传给用户端。

服务后台「测试客户端」仍使用独立的网关测试页 `apps/gateway/client/`，不是本目录的演示登录页。其运行方式见[服务管理端说明](../xyuno-service-admin/README.md)。本轮用户端假数据交互不调用真实设备或供应商。
