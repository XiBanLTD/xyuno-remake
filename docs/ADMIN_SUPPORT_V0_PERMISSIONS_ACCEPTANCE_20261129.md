# v0 客服租户权限与撤权验收

日期：2026-11-29。本轮经当前本地 Docker 22800 / 22801 的实际管理 HTTP 与 WebSocket 验证 v0 旧 Python dealer、v0 原生受限客服，并回归 v1 原生受限客服。三类实测身份均通过会话 / 附件租户隔离、越权拒绝及撤权后 HTTP / WS 拒绝检查。

没有修改产品源码、重建镜像、提交、push 或部署。开始时既有 Docker 容器已停止，本轮恢复原容器后测试；旧 18084 / 19190 服务未停止。测试使用隔离本地合成数据和专用身份，不修改旧仓源码。本轮为 HTTP / WS 权限验收，没有新增浏览器操作；浏览器证据见 [同日客服页面验收](ADMIN_SUPPORT_V0_BROWSER_ACCEPTANCE_20261129.md)，运行与隔离背景见 [Docker 记录](DOCKER_V0_V1_LOCAL_ACCEPTANCE_20261129.md)。

## 身份模型与实际入口

| 身份 | 来源与范围 | 本轮验证 |
| --- | --- | --- |
| v0 Python dealer | 原旧 Python `create_dealer` / bootstrap 签发和认证；独立 dealer 租户 | 本租户会话操作、跨租户拒绝、WS 租户过滤及停用失效 |
| v0 原生受限客服 | `review_ticket_operators` 中的实际 SHA-256 摘要凭据，`role=admin`、`access=review_tickets`，绑定上述本地租户 | 客服能力、非客服接口拒绝、租户隔离与撤权 |
| v1 原生受限客服 | 本套 `review_ticket_operators` 实际凭据，`role=admin`、`access=review_tickets`，绑定 v1 合成租户 | 同类权限矩阵回归；没有测试 v1 Python dealer |
| superadmin | 既有本地管理身份 | 保留全局可见语义，跨租户样本可见符合预期 |

dealer 与原生受限客服不是同一种身份，也不据本次会话接口结果声称二者全部能力相同。原生客服虽然返回 `role=admin`，仍受其 `tenant_id` 和 `review_tickets` 能力限制，不能解释为全局管理员。

全部业务授权、列表、详情、回复、receipt、附件 URL 授权及 WS 经公开 Docker 入口：v0 为 `/business-targets/v0/product/*`，v1 为 `/admin/v1/product/*`。v0 Python 专用 dealer 的创建 / 停用走已有本地 19190 控制接口，因为 Docker 公开代理没有开放这些 access 写操作。

## 权限矩阵

| 场景 | v0 原生客服 | v0 dealer | v1 原生客服 |
| --- | --- | --- | --- |
| session、本租户列表 / 详情 | 200；列表只含本租户 | 同左 | 同左 |
| 本租户引用附件的授权与图片读取 | 200 | 200 | 200 |
| 本租户回复与原请求 receipt | 200 | 200 | 200 |
| 异租户详情、回复、receipt | 404 | 404 | 404 |
| 异租户附件 / 本工单错配其他租户附件 | 404 | 404 | 404 |
| accounts、reports、creators、dashboard | 403 | 未将原生客服限制套用于 dealer | 403 |
| WS 事件范围 | 收到本租户事件，未收到异租户事件 | 同左 | 同左 |
| 撤权后列表与新附件授权 | 401 | 401 | 401 |
| 撤权后原 key POST 重放与 receipt | 401；另有定向补测 | 本项未单独追加 dealer 重放测试 | 401 |

同键请求与旧 receipt 不绕过当前身份检查。v0 定向补测先以专用受限客服完成原回复 / receipt 200，再停用该身份，原 key POST 与原 receipt 都返回 401；不以更换幂等键来试探已执行结果。

## 撤权与 WebSocket

| 身份 | 已连接 WS 关闭 | 从撤权操作发起至关闭 | 重连 | 撤权后新事件 |
| --- | --- | --- | --- | --- |
| v0 原生受限客服 | 4001 | 724 ms | 4001，无 ready / 业务事件 | 未收到 |
| v0 Python dealer | 4001 | 746 ms | 4001，无 ready / 业务事件 | 未收到 |
| v1 原生受限客服 | 4001 | 737 ms | 4001，无 ready / 业务事件 | 未收到 |

这些耗时从专用撤权 SQL / 控制请求**开始发起**计时，包含处理时间，是本轮观察的上界，不是从事务 commit 后测得的精确延迟或服务 SLA。上述 4001 是管理 WS 结果，不沿用此前用户 WS 的 1008。

## 附件签名的独立边界

附件授权 API 与签名文件读取是两个步骤。授权请求两版均经 Docker；返回链接的实际图片字节，v0 从旧本地 18084 读取，v1 经 Docker 22801 读取。因此不称 v0 图片字节已经全部通过 Docker Web 代理。

追加使用两版新专用原生受限身份实测：附件授权 200 → 图片读取 200 → 停用身份 → 同一授权 API 401 → **原已签发 URL 立即读回仍为 200**。读回时剩余有效期 v0 为 300 秒、v1 为 298 秒，记录见 `signed-url-revocation.json`。URL / 签名只在测试进程内存中使用，没有写入证据。

这与既有 300 秒签名契约一致：签名按对象与到期时间授权，独立于客服当前身份。撤权阻止新授权，并不立即吊销已经发出的短期链接；不能声称所有附件 URL 即时失效。本轮未等待有效期结束、未修改 TTL 或产品逻辑，也未把立即读回结果写成到期后验证。

## 证据与数据收尾

最终脱敏汇总：`.runtime/docker-versions/permissions/summary.json`（`passed=true`），包含：

- `v0.json`：run `perm_de987c6b8b2f`，旧 Python dealer 与原生受限客服的完整矩阵。
- `v1.json`：run `perm_158b1a60de0c`，v1 原生受限客服矩阵。
- `v0-revoked-replay.json`：v0 撤权后原 key 重放 / receipt 定向补测。
- `signed-url-revocation.json`：两版撤权后新授权拒绝、既签发图片 URL 在剩余有效期内仍可读取。
- 汇总中的 `credential_cleanup_audit`：本轮包括失败测试准备在内，v0 原生身份 3 个、v1 原生身份 3 个、Python 专用 dealer 3 个，最终 `active=0`。

不输出 Token、签名链接或数据库密码。合成会话、回复、附件与事件留在隔离数据库 / 私有存储中，不删除原有数据或回执。测试脚本曾修正样本字段、对象磁盘 key 与 v1 `session.principal` 包裹读取；这些是测试准备修正，不是产品权限缺陷，也没有为了让测试通过放宽 ACL。

真实用户 SK / gateway identity、受限身份浏览器页面完整矩阵、云 OSS、v1 外部资源全链路及签名链接到期后的本轮重新读取仍不在已验收范围。本轮结果不能替代生产配置或真实用户认证验收。
