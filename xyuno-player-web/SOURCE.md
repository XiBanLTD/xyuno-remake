# 来源与许可标注

`xyuno-player-web/` 的源码复制自本公司 V4 仓库，复制后的改动以 remake 仓库的提交为准。

| 项 | 值 |
| --- | --- |
| 来源仓库 | `https://github.com/XiBanLTD/xyuno-v2.git`（本机只读副本 `/Users/markqin/xb-project/xyuno-v2`） |
| 基线 | `origin/main` `8c085530de8b0e8af270418c22c89fd7e7b4c93f`（2026-12-27，`fix(player): 主动停止生成前确认，禁用会话和创作页下拉刷新`） |
| 复制日期 | 2026-12-29 |
| 取文件方式 | `git archive 8c08553 apps/player-web packages/web-shared packages/contracts`，另取 `tools/web/card-widget-overlays.js`、`card-widget-runtime.js`；不读工作树，不带 `.git`、`node_modules`、`dist`、`.env*` |
| V4 仓库许可 | 无根 `LICENSE`，属本公司内部仓库 |

## 复制范围

| 复制 | 目标位置 |
| --- | --- |
| `apps/player-web/`（`src`、`index.html`、`tsconfig.json`、`vite.config.ts`、`.gitignore`、`.prettier*`） | 同路径 |
| `apps/player-web/resources/artwork/**` | `apps/player-web/public/artwork/**`（由 Vite 按 `<挂载>/artwork/` 提供） |
| `apps/player-web/resources/covers.sha256`、写卡指南 HTML | 同路径（写卡指南由 `StudioView.vue` 以 `?url` 引用并打进 `assets/`） |
| `packages/web-shared/` | 同路径，含字体与 OFL 许可文件 |
| `packages/contracts/{index.mjs,types.ts,package.json,README.md,runtime/**,lingxin/**}` | 同路径，前端专用副本，不与 `xyuno-backend/packages/xinyuzhou-contracts` 合并 |
| `tools/web/card-widget-overlays.js`、`card-widget-runtime.js` | 同路径（`PreviewWidgetFrame.vue` 以 `?raw` 引用，设计文档 2.3 未列出，实施时发现） |
| `tests/fixtures/presentation/{avatar.html,showcase.html,sample-card.md,preview-drafts.mjs}` | `tests/fixtures/v4/`（R1 作品内容校验样例；`preview-drafts.mjs` 只改了 `role-presentation.mjs` 的相对路径） |

## 未复制

`apps/player-web/{main.mjs,site.mjs}`（V4 站点服务）、`resources/legal.json`（改用 v1 `GET /api/v1/legal`）、`public/wxpay/`（批 3）、`apps/admin-web/`、`apps/player-app/`、`apps/player-ios/`（批 7）、`packages/contracts/android-download.json`、V4 服务端目录、`tests/`、`tools/` 的其余文件、任何凭据、`.env*`、`deploy/**`、`package-lock.json`。

## 第三方资源

- 字体随文件保留许可：`packages/web-shared/src/assets/fonts/OFL.txt`、`Inter-OFL.txt`。
- npm 依赖的许可由 `bun.lock` 追溯。
- 不在原文件加文件头批注，不改原有注释中的作者信息。

## 已知遗留

- `packages/contracts/runtime/product-models.mjs` 引用未复制的 `server-runtime/errors.mjs`。前端没有引用该文件，构建不受影响，原样保留。

## 复制后删除（批 1 步骤 1-2）

- 设备层：`packages/web-shared/src/services/local-chat/`、`apps/player-web/src/services/local-chat/`（其中通用的带 CSRF 请求封装改放 `apps/player-web/src/services/session-fetch.ts`）、`contracts/runtime/device-*.mjs`、`backup-guidance.mjs`、`DeviceArchive.vue`、`WorkspaceBackupImport.vue`、`services/backup-guidance.ts`。
- 浏览器端输入检测：`services/input-moderation.ts`、`contracts/runtime/aliyun-rpc.mjs`。
- 本地测试会话：`web-shared/src/services/local-test-session.ts`。
- SK 直连与独立工作区模式：`web-shared/src/services/chat.ts`，`api.ts` 中的 `Authorization: Bearer`、`/gateway/v1/*` 改写、`/app2-api/state`、NDJSON 读取与候选窗口。
- 保留 `contracts/runtime/stream-playout.mjs`：`reply-reveal.ts` 用它对已交付全文做本地展示动效，不涉及未检测内容。
- `store.ts` 里只在无业务服务时可达的旧分支（本地生成、本地回滚等）未逐段清理，`connect()` 在业务服务不可用时直接失败，这些分支不可达。
