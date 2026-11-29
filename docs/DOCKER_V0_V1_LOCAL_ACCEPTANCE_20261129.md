# Docker v0 / v1 本地运行与验收（2026-11-29）

本次在实际工作区 `/Users/markqin/xb-project/xyuno-remake` 构建并运行固定 v0 / v1 容器入口，保留原本地服务。仅本地构建与验证，未提交、push、推送镜像或部署；没有复制生产凭据、旧真实数据，也没有将旧仓挂载进容器。

v0 采用**外部旧服务模式**：客服 UI、代理及独立工单服务容器化，旧业务与旧 Python 认证仍依赖已登记的本机 18084 / 19190。v1 运行 Client、singleton worker、Business、管理认证 / 技术服务与两个管理前端；平台只包含明确的本地认证基线和既有只读切片。当前不是可脱离外部依赖的完整离线发行，也不是旧用户真实身份及 v1 全业务链路验收。

## 入口与范围

| 地址 | 固定目标 | 运行范围 |
| --- | --- | --- |
| `http://v0.localhost:22800` | `v0-local-docker` | v0 Business Admin、旧业务 / 认证代理、独立工单 |
| `http://v1.localhost:22801` | `v1-local-docker` | v1 Business Admin 与 Client API 代理 |
| `http://v1.localhost:22802` | v1 技术管理 | Service Admin UI 与本套认证 / 技术 API |

端口仅绑定宿主 `127.0.0.1`。浏览器使用上述不同主机名；不同端口本身不提供 Cookie 隔离。两个 Business 产物在构建阶段固定目标，代理拒绝另一版 API 命名空间，不接受任意 upstream。v1 技术页不是新增的终端用户 Client UI。

v0 relay 显式指向 `host.docker.internal:18084` 与 `:19190`；所需旧服务启动及限制见 [原本地说明](../tools/business-v0-local/README.md)。来源 commit 与允许范围内未提交源码的 SHA-256 登记于 `.runtime/docker-versions/external-source-manifest.json`，它是外部依赖来源记录，不代表旧源码已经打包。旧身份替身没有加入镜像；外部旧本地服务既有用户 identity 契约替身的限制仍然存在，不能称为真实用户认证通过。

v1 `WEBAPP2_UPSTREAM` 指向 `host.docker.internal:18081`，真实用户 gateway、C++ 与独立资源适配器仍是待核实的外部依赖。不得将管理登录或进程 ready 等同于这些链路可用。

## 镜像与源码记录

构建入口为 [build-local.sh](../deploy/versions/build-local.sh)，三个后端基础镜像使用当前源码及锁文件打包，再生成版本运行镜像。后端和 Web 指定 `linux/amd64`；relay 采用本机 Docker 构建架构。

| 镜像 | 本次实际 image ID | 架构 |
| --- | --- | --- |
| `xyuno-v0-web:local` | `sha256:07be2eaec8fa9f3c14445573409d4737630622c8ecdd04b64b568ed1e1446d27` | `linux/amd64` |
| `xyuno-v0-orders:local` | `sha256:53613382fab9c53aa72924e12d1ee2ca02a5db5d902efb55c5007e4a2c85d5f2` | `linux/amd64` |
| `xyuno-v1-web:local` | `sha256:a245e248fb03721190e79a7c3db0e1e34bcf630d23394c3f8fca94bace9aaa59` | `linux/amd64` |
| `xyuno-v1-client:local` | `sha256:fa639b2365680fafc72bf6d87107c7c02d2613a289d82c6b63fc7d09e81d4c2a` | `linux/amd64` |
| `xyuno-v1-business:local` | `sha256:af3660734ecb858f06effa0281ed362f82f77d95135e0d89fca9e646a3875c97` | `linux/amd64` |
| `xyuno-v1-platform:local` | `sha256:8cde6527752bf9a8bdbe8378f2dbad1f037f4377393d95e8520fbf99bb58c6f2` | `linux/amd64` |
| `xyuno-local-relay:local` | `sha256:930a9df5e10a11cb6b52113b4ba72cb500d65dad4f3c95532492d295bdf3e4cf` | `linux/arm64` |

源码基准 commit：`38c0bfe330284f83035894145861f987d328f54a`；本次含未提交实现，精确输入同时依赖 manifest 中的文件哈希。本机 Docker 为七个应用镜像记录了 `<镜像名>@sha256:…` 的 `RepoDigests`，其哈希与表内 ID 一致；没有向远端 registry 推送，不能据此声称远端可拉取。

镜像未推送 registry，实际 `RepoDigests` 与架构以 `.runtime/docker-versions/release-manifest.json` 为准；本地 image ID 不写成 registry digest。manifest 同时记录源码 commit、相关未提交文件哈希与外部旧来源。基础 `:versions-base` 镜像属于构建中间产物，不是额外应用入口。

`record-release.mjs` 生成 `compose.v0.locked.json` / `compose.v1.locked.json`，将本套全部应用与迁移服务固定到真实 image ID。重建后应保留上一套 manifest、locked 文件及兼容配置，再记录新组，避免用可变 `:local` 标签当作回退依据。

## 数据库、账号、网络与卷

同一个独立 PostgreSQL 17 容器承载四库。此实例未发布宿主 PG 端口，使用专用卷 `xyuno_versions_pg_data`；共享实例自然共用这个 PG 卷，不声称两版使用物理独立 PG 存储。

| 数据库 | 迁移身份 | 日常身份 |
| --- | --- | --- |
| `xyuno_v0_orders` | `xyuno_v0_orders_migrate` | `xyuno_v0_orders_run` |
| `xyuno_v1_client` | `xyuno_v1_client_migrate` | `xyuno_v1_client_run` |
| `xyuno_v1_business` | `xyuno_v1_business_migrate` | `xyuno_v1_business_run` |
| `xyuno_v1_platform` | `xyuno_v1_platform_migrate` | `xyuno_v1_platform_run` |

`xyuno_local_admin` 仅用于新实例初始化和本地管理，不供应用连接。八个应用角色均不是超级用户，无建库 / 建角色权限；撤销各库 PUBLIC 访问，每个角色仅可连接自己的库。`release_guard.identity` 绑定库归属；运行镜像还校验固定发行版本、进程角色、数据库身份、实际库名与当前账号。迁移各自在目标库保存记录，日常角色不能修改归属与迁移记录。

v0 工单初始化与 `source_identity` 写入属于显式迁移步骤，运行时采用 preprovisioned 模式检查，保留旧来源绑定；v1 prompts 建表移入 Business 迁移。platform 的本地基线及认证迁移不代表旧 Python 全控制面迁移完成。

| 资源 | 实际名称 / 归属 |
| --- | --- |
| Compose projects | `xyuno-versions-db`、`xyuno-v0`、`xyuno-v1` |
| v0 网络 | `xyuno_v0_app`、`xyuno_v0_data` |
| v1 网络 | `xyuno_v1_app`、`xyuno_v1_data` |
| PG | 同时加入两个 data 网络；应用不加入另一版网络 |
| v1 附件卷 | `xyuno_v1_private_assets`，仅本套 Client / worker 共用 |
| v0 附件 / 旧权威库 | 仍在外部旧服务私有存储，不在新 PG 或 v1 附件卷 |
| secrets | `.runtime/docker-versions/secrets/` 下本地随机文件，运行时只读注入指定服务 |

不在文档、日志或镜像层列出密码、Token 或签名 URL。首次准备使用新本地随机材料，重复准备保留现有值；不要删除 secrets 后复用已有 PG 卷，否则初始化账号与新文件不匹配。

## 首次构建与启动

在工作区根执行，先确认 Docker 已启动，22800—22802 未被其他进程占用，旧 18084 / 19190 是已确认的本地目标。首次空卷流程：

```sh
node deploy/versions/prepare-local.mjs /Users/markqin/xb-project/xyuno
sh deploy/versions/build-local.sh
node deploy/versions/record-release.mjs
docker compose -f deploy/versions/compose.postgres.yaml up -d --wait

docker compose -f deploy/versions/compose.v0.yaml -f .runtime/docker-versions/compose.v0.locked.json run --rm migrate
docker compose -f deploy/versions/compose.v1.yaml -f .runtime/docker-versions/compose.v1.locked.json run --rm migrate-client
docker compose -f deploy/versions/compose.v1.yaml -f .runtime/docker-versions/compose.v1.locked.json run --rm migrate-business
docker compose -f deploy/versions/compose.v1.yaml -f .runtime/docker-versions/compose.v1.locked.json run --rm migrate-platform
docker compose -f deploy/versions/compose.v1.yaml -f .runtime/docker-versions/compose.v1.locked.json run --rm --no-deps initialize-client-archive

docker compose -f deploy/versions/compose.v0.yaml -f .runtime/docker-versions/compose.v0.locked.json up -d
docker compose -f deploy/versions/compose.v1.yaml -f .runtime/docker-versions/compose.v1.locked.json up -d
```

首次迁移后、启动前的 `initialize-client-archive` 使用迁移身份执行原归档 staging，保留原业务锁与冲突语义；本次空库 staging 各为 0。普通重启无需重新生成 secret、重建数据库或重复初始化。重新启动已停止容器用上述最后两条 `up -d`；PG 停止过则先执行 PG 的 `up -d --wait`。需要重启现有进程时：

```sh
docker compose -f deploy/versions/compose.v0.yaml restart
docker compose -f deploy/versions/compose.v1.yaml restart
```

## 验收证据与未完成项

| 检查 | 本次结果 / 证据 |
| --- | --- |
| 本地构建与启动 | 七个应用镜像构建成功，两套应用 Up；三个 Web 端口和 v1 service-admin ready 通过 |
| 数据库隔离 | 八角色 × 四库，32 次连接核验：本库允许，其余三库均拒绝 |
| 日常账号及错目标保护 | 四个运行角色均不能建 schema 或改归属 / 迁移记录；v0 orders、v1 client、v1 platform 改发行 / 角色在连接前拒绝；`guard-verification.json` 七项通过 |
| 管理入口 | `entrypoint-verification.json` 18 项通过：旧服务真实本地管理身份（非生产身份）的认证代理、v1 管理登录及 HttpOnly / Strict Cookie、会话与列表、双向 Bearer 拒绝、另一版路由 404、跨主机 Origin 403、两版 WS ready / checkpoint、logout 后拒绝 |
| 客服真实写事务 | `support-write-verification.json` 两版分别创建带本地验收标记的新合成票据，经 Docker 公开管理入口回复、同 key 重放、receipt、属主数据库读回 answered 与原回复、恰好一个回复事件通过 |
| 私有附件 | v1 实际卷写入 / 签名 HTTP 200、独立测试密钥 403、v0 拒绝 v1 对象路由 404；临时文件已清理，记录见 `asset-verification.json` |
| 源码核验 | 后端 API 源码类型检查通过；新增 Origin 测试 9 项通过。service-admin 本机全量类型检查因既有 `node_modules` 的 `xinyuzhou-api` file 副本缺文件失败，未声称全量通过；Docker 使用实际 vendor 源码并完成上述登录验证 |

上述 JSON 均在 `.runtime/docker-versions/`。管理入口“浏览器登录”测试发送浏览器约束头并检查响应 / Cookie，不代表浏览器引擎交互验收；客服写测试的用户侧为属主数据库读回，不是用户 HTTP 认证闭环。

迁移记录已分别读取，见 `migration-journals.json`：

| 库 | 记录与条数 |
| --- | --- |
| v0 orders | `business_archive.migrations`：15 |
| v1 Business | `business_archive.migrations`：15 |
| v1 Client | email：5；core：7；sessions：2；product：9；control：1；billing.billing：1（各自原迁移记录） |
| v1 Platform | `platform.admin_auth_migrations`：5；`release_guard.migrations`：1 |

两套应用已实际 `restart`，重启后全部 Up，Web 和平台健康检查通过。`restart-verification.json` 只读核验原两版票据：原 receipt 仍对应原 `message_id`，answered、回复原文及恰好一个持久化回复事件均保留；没有通过再次写回复制造重启通过。该验证证明本次应用重启后的记录保留，不替代 PG 灾难恢复或旧镜像降级验证。

可重跑的核验入口（会使用本地私有凭据，但不打印值）：

```sh
python3 deploy/versions/check-isolation.py
node deploy/versions/verify-entrypoints.mjs
python3 deploy/versions/verify-assets.py
node deploy/versions/verify-support-write.mjs
```

`verify-support-write.mjs` 会为两版创建新的唯一标记合成票据并执行回复，保留验收数据供重启核对，仅对已确认本地环境运行。`check-isolation.py` 是只读连接矩阵。`verify-entrypoints.mjs` 创建再撤销本地管理会话，不创建 / 回复客服工单，也不使用浏览器引擎。`verify-assets.py` 写入临时测试附件，经 HTTP 读回后清理；独立测试密钥被拒绝不等于已验证真实 v0 附件密钥的双向互访。

本轮 Docker 初验未使用浏览器引擎；同日后续已补 [v0 客服真实浏览器验收与 v1 回归](ADMIN_SUPPORT_V0_BROWSER_ACCEPTANCE_20261129.md)，覆盖管理登录、列表、历史、回复与图片，并验证 v0 合成消息事务经 WS 更新管理页面，以及两个独立浏览器管理会话间的回复无刷新同步。后续未修改产品代码或重建镜像。真实旧用户登录 / 提问 / 回复闭环、v1 用户 gateway / 外部资源全链路、备份恢复与镜像降级仍未验收。既有宿主客服 P0 的证据与限制见 [P0 记录](ADMIN_SUPPORT_LOCAL_P0_ACCEPTANCE_20261129.md)，不能直接转算为本次容器验收。

同日另补 [v0 客服权限与 v1 回归](ADMIN_SUPPORT_V0_PERMISSIONS_ACCEPTANCE_20261129.md)：覆盖租户 / 附件隔离、越权拒绝、撤权后 HTTP 401 与管理 WS 4001。另已实测撤权后新附件授权 401，但两版原已签 URL 在剩余有效期内立即读取仍为 200，保留既有 300 秒签名语义，不能称旧链接立即失效。该轮未改产品源码或重建镜像。

同日后续 [两版客服异常恢复验收](ADMIN_SUPPORT_V0_RECOVERY_ACCEPTANCE_20261129.md) 使用真实浏览器与后端提交验证超时未知结果、只读核实、原键幂等、WS 游标补消息及草稿保留。故障由测试上下文注入，未伪造后端成功，未修改产品源码或重建镜像。

## 停止与回退

独立停止一套不会停止另一套或删除数据库、附件、回执及未知结果记录：

```sh
docker compose -f deploy/versions/compose.v0.yaml stop
docker compose -f deploy/versions/compose.v1.yaml stop
```

两套都不再使用数据库后，才停止共享 PG：

```sh
docker compose -f deploy/versions/compose.postgres.yaml stop
```

本次为首组本地镜像，没有可声称已验证的上一组应用回退点。后续回退先确认 schema 向后兼容，再以保留的旧 locked override 和对应配置对**本版**执行 `up -d`，例如：

```sh
docker compose -f deploy/versions/compose.v0.yaml -f /已确认回退记录/compose.v0.locked.json up -d
```

上条路径是占位，不能原样运行。回退不做 down migration、不删卷、不改接另一版本，也不清除 source_identity 或未知结果证据。现有宿主开发入口没有被接管，本次 Docker 入口停止后可继续使用原入口；这不等于两者拥有同一数据库或同一试用数据。
