# xyuno-player-web

v1 玩家端。Vue 3 + Vite，界面沿用 V4 玩家端，数据接 v1 Client 的服务端会话。不适用管理端的 React + shadcn/ui 约定。

设计与分步见 [玩家端接 v1 设计](../docs/PLAYER_WEB_ON_V1_DESIGN_20261229.md)，来源与许可见 [SOURCE.md](SOURCE.md)。

## 来源

| 项 | 值 |
| --- | --- |
| 来源仓库 | V4（`XiBanLTD/xyuno-v2`），只读 |
| 分支与提交 | `origin/main` `8c085530de8b0e8af270418c22c89fd7e7b4c93f` |
| 复制日期 | 2026-12-29 |

改动原则：只复制源码，不带 `.git`、凭据、`.env*`、生产配置；保持 V4 的相对目录，原有 `../../packages/...` 引用不改；V4 的设备层、浏览器端输入检测、SK 直连、运营入口删除；不改 v1 接口协议与业务流程，v1 没有的功能隐藏或标"未开放"。此后改动以 remake 提交为准，不回合 V4。

## 目录

```text
apps/player-web/       玩家端入口、视图、组件、服务
packages/web-shared/   前端共用代码
packages/contracts/    前端专用 contracts 副本
tools/web/             角色卡挂件注入脚本（被 PreviewWidgetFrame 引用）
```

## 命令

全部用 bun，在 `xyuno-player-web/` 下执行。

| 命令 | 作用 |
| --- | --- |
| `bun install` | 安装依赖，版本为 V4 锁文件的精确解析值 |
| `bun run dev` | 开发服务器，`http://127.0.0.1:18083/webapp2/` |
| `bun run typecheck` | `vue-tsc` 类型检查 |
| `bun run build` | 类型检查后构建到 `apps/player-web/dist/`，`base` 为 `./`，`vendor/` 为 opus-recorder 的 worker |
| `bun run preview` | 预览构建产物 |

页面挂载路径固定为 `/webapp2/`，与 v1 Client 的 Cookie `Path=/webapp2/` 一致。
