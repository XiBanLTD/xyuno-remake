# Gin 对接测试服务

独立 Go + Gin 测试 Client，支持 JSON 回显、随机生成账号摘要与统计，以及向 Business Admin 的 `POST /internal/v1/ingest/entities` 上报。监听端和出站连接分别配置 `plain`、`tls` 或 `mtls`。

## 本地启动

需要 Go 1.23 或以上版本。首次运行会按 `go.mod` 下载依赖。

```sh
cd /Users/markqin/xb-project/xyuno-remake/tools/gin-test-server
mkdir -p ../../.runtime/gin-test-server
chmod 700 ../../.runtime/gin-test-server
openssl rand -hex 32 > ../../.runtime/gin-test-server/server.token
chmod 600 ../../.runtime/gin-test-server/server.token
cp config.example.json config.local.json
```

编辑 `config.local.json`。仅测试回显与数据生成时，将 `business.origin` 设为 `""`。准备上报时，填写实际测试环境的 Business 收件地址，并让 `business.token_file` 指向该环境 `CASE_ARCHIVE_TOKEN_FILE` 使用的凭据文件。

本仓库通过 `scripts/run-business-admin.sh` 启动的本地 Business 使用 `http://127.0.0.1:18190` 收件，凭据路径为 `../../.runtime/business-admin-local/case.token`，可将这两项分别填入 `business.origin` 和 `business.token_file`。`18090` 是后端未覆盖环境变量时的默认端口，使用前核对实际监听配置。

```sh
go run . -config config.local.json
```

配置内的相对文件路径从启动命令的工作目录解析。默认监听 `127.0.0.1:18380`，默认连接范围为数字回环地址。所有受保护接口使用 `token_file` 中的 Bearer，文件内容至少 32 字节。

另开终端验证。以下命令将本地凭据读入变量，响应中不包含凭据。

```sh
cd /Users/markqin/xb-project/xyuno-remake/tools/gin-test-server
GIN_TEST_TOKEN="$(cat ../../.runtime/gin-test-server/server.token)"
curl --fail-with-body http://127.0.0.1:18380/healthz
curl --fail-with-body http://127.0.0.1:18380/test/echo \
  -H "Authorization: Bearer $GIN_TEST_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"message":"你好，Gin"}'
```

## 随机假数据与上报

`count` 为账号数，范围 `1–250`。每个账号生成一条 `account.summary` 和一条 `account.stats`，包含昵称、注册时间、内测标记、在线时长、最近活跃和数据用量。账号 ID 为随机 `demo-gin-*`，租户为 `demo-gin`，邮箱使用 `example.invalid`。

```sh
# 生成并查看数据
curl --fail-with-body http://127.0.0.1:18380/test/fake-data \
  -H "Authorization: Bearer $GIN_TEST_TOKEN" \
  -H 'Content-Type: application/json' -d '{"count":5}'

# 发送给 Business 校验，dry_run 默认为 true
curl --fail-with-body http://127.0.0.1:18380/test/push \
  -H "Authorization: Bearer $GIN_TEST_TOKEN" \
  -H 'Content-Type: application/json' -d '{"count":5,"dry_run":true}'

# 写入测试 Business 数据库
curl --fail-with-body http://127.0.0.1:18380/test/push \
  -H "Authorization: Bearer $GIN_TEST_TOKEN" \
  -H 'Content-Type: application/json' -d '{"count":5,"dry_run":false}'
```

每次调用都会生成一批新账号。查看返回的 `upstream_status`、`receipt.data.results` 和 `account_ids`，逐项回执的 `accepted` 表示接收成功。部分条目被拒绝时返回 HTTP 502 和 `items_rejected`。请求超时、回执缺项或格式无效时返回 `delivery_unknown`，应先用返回的账号 ID 核对接收结果。

写入成功后，在连接同一测试 Business 后端的管理端中打开「用户管理 → 账号 → 客户」，搜索 `demo-gin-` 或返回的账号 ID。使用平台超级管理员，或具有 `demo-gin` 租户权限的管理账号。`dry_run:true` 只进行接收端校验，页面不会出现该批账号。

真实上报生成的账号同时保存在 Gin 进程内，供 Business 的 UserSync 反向读取。对应接口为 `GET /internal/v1/business-admin/product/accounts` 与 `GET /internal/v1/business-admin/product/accounts/:id`，需要同一 Gin Bearer 及既有 `X-Review-Actor` 平台超级管理员委托身份。Gin 重启会清空这份内存数据，Business 已接收的数据由其数据库保存。

## 两端加密配置

`transport` 控制请求进入 Gin 的方式，`business.transport` 控制 Gin 向 Business 发请求的方式。对端监听配置须与调用方使用的方式一致。

| 模式 | Gin 监听端 | 调用方／Business 出站端 |
| --- | --- | --- |
| `plain` | HTTP | 使用 `http://`，TLS 字段留空 |
| `tls` | 配置 `cert_file`、`key_file` | 使用 `https://`，以 `ca_file` 信任测试 CA，可设置 `server_name` 校验证书名称 |
| `mtls` | 配置 `cert_file`、`key_file`、`ca_file`，验证调用方证书 | 在 TLS 配置基础上提供调用方的 `cert_file`、`key_file` |

例如将 Gin 监听改为双向 TLS。

```json
"transport": {
  "mode": "mtls",
  "cert_file": "/absolute/path/gin.pem",
  "key_file": "/absolute/path/gin.key",
  "ca_file": "/absolute/path/test-ca.pem"
}
```

调用该监听的测试 client 同时配置 CA、客户端证书和私钥。使用 curl 时可按证书名称访问回环地址。

```sh
curl --fail-with-body \
  --resolve gin.test:18380:127.0.0.1 \
  --cacert /absolute/path/test-ca.pem \
  --cert /absolute/path/caller.pem --key /absolute/path/caller.key \
  https://gin.test:18380/healthz
```

Gin 向启用 mTLS 的 Business 测试接收端上报时，设置 `business.origin` 为 `https://127.0.0.1:接收端口`，在 `business.transport` 填写 `mode: "mtls"`、Gin 出站证书和私钥、Business 的 CA，并将 `server_name` 设为 Business 证书中的名称。各模式均保留应用 Bearer 校验。

跨机器直连测试时，在配置顶层显式设置 `"allow_remote": true`，对应方向使用 `tls` 或 `mtls`。监听地址填写本机 IP 和端口，Business 地址可填写测试服务器 IP 或域名，证书须与访问名称匹配。

## 接入已有通信节点

现有受管通信使用独立 Node 节点、控制面证书、数据面证书和双方向启用流程。可将 Gin 的 `plain` 回环监听作为 Client 节点的 `CLIENT_INTERNAL_PORT`，将 `business.origin` 指向 Client 节点的本机出站监听。两个应用凭据分别与节点对应方向的配置对齐。

跨机器连接由通信节点执行 HTTPS + mTLS。证书签发、控制心跳、通信测试和启用按现有「系统配置 → 服务间通信」流程完成，操作说明见[通信节点手册](../../xyuno-backend/services/communication-node/README.md)。

## 同一进程的双目标测试

可选配置 `targets.v0` / `targets.v1` 分别填写 `business`、`token_file` 和 `readback_listen`（见 config.multi-target.example.json）。未配置 targets 时保留原行为。已有 `business` 与 `/test/push` 继续使用原单目标及独立内存仓。

`POST /test/push/v0`、`POST /test/push/v1` 仍使用 Gin 顶层管理 Bearer，正文与原 `/test/push` 相同，默认 `dry_run:true`。请求不能指定地址或凭据，未知目标拒绝。每个目标的 `business.token_file` 仅用于向该固定业务目标出站上报；目标 `token_file` 仅供该目标反向读取，不具备触发生成、上报的管理权限。三个反读 Bearer 必须各不相同。

目标 `readback_listen` 只能配置数字回环地址。该 HTTP 监听仅开放既有两条 `GET /internal/v1/business-admin/product/accounts[/:id]`，需要对应目标的反读 Bearer 和 `X-Review-Actor` 平台超级管理员委托身份；不开放测试写入或其它业务路由。v0 / v1 只读取各自生成的账号，不共享主监听的旧账号仓。非 dry-run 的原请求即使回执未知也保留账号，以支持核对原请求；不会自动重发。

这些配置仅提供测试 Client 合约；业务目标须独立实现接收端，不能由 Gin 配置推定 v0 已支持新协议。示例回环端口为 v0 接收 18400 / 反读 18401、v1 接收 18290 / 反读 18291。容器使用这些回环连接时应共享对应主机网络，不能把仅回环监听误当作对外发布端口。

## v1 自动同步与送达状态

`auto_sync` 是每个固定目标独立启用的测试能力。省略时保留手动模式，原 `/test/push`、`/test/push/v0`、`/test/push/v1` 的默认 dry-run 行为不变。双目标示例仅在 `targets.v1` 配置自动同步，**不会向 v0 发送 settings 或 checkpoints**。单目标使用时可将同样字段放在配置顶层。

```json
"auto_sync": {
  "state_file": "/state/v1-sync.json",
  "count": 1
}
```

- 每 60 秒读取目标 Business 的 `GET /internal/v1/ingest/settings`。首次拿到有效配置后立即正式发送一组 `count` 个测试账号；以后按 `stats_interval_minutes` 更新**同一组账号**，不每轮创建新账号。`count` 为 1–250，账号 ID、注册时间和版本跨重启保持；统计值为测试数据，不代表真实业务事实。
- 变更同步间隔在下一次读取生效，周期从上次完整确认时间计算。读取失败保留最近一次有效配置；从未读成功则等待，不用默认 15 分钟伪装已应用设置。日志中的 HTTP 403 通常表示接口未授权；恢复授权后下一次轮询自然恢复。
- 每条实体在请求前保存固定 payload、revision 和序号。只对有效逐项回执的 `accepted` / `duplicate` 推进水位；超时、格式无效或回执缺项保留原内容，下一轮安全重发。HTTP 权限等错误记为可重试阻塞，权限恢复可继续；逐项 `rejected` / `stale` 保留为业务阻塞，不无限重发无效条目，也不跳过它创建新批次。状态文件记录失败类别；此类阻塞应核对原回执及接收端数据后再处理，不删除文件“重置”。
- 每分钟向 `POST /internal/v1/ingest/checkpoints` 上报 `account.summary` 和 `account.stats` 两条自动同步流。送达进度取连续已确认序号，积压包含阻塞，空洞后的成功不越过空洞。checkpoint 失败只在下次重报当前快照，不重发已确认实体。不把手动 push 的临时批次计入这两条自动流；同一 Business 不可再部署另一个同名流上报者，以免覆盖状态。
- 重启先恢复自动账号供 Business 反读，再重放未确认实体；不会因启动生成另一批账号。原手动 push 的账号仍保持原有内存语义。锁文件阻止两个进程共享同一状态文件；状态版本、目标或账号数不匹配时拒绝启动。配置中的 origin、反读监听和 count 应保持稳定，迁移前保留状态并核对接收端水位。
- 状态持久写入失败会停止自动任务，`/healthz` 返回 503；普通网络、接口权限或回执失败会保留待发状态并在后续轮询处理。不要通过删除状态文件绕过失败。

使用受管通信节点时，Client → Business 必须显式放行以下三项，并完成对应方向的测试与启用。连接显示“已启用”不代表每个 API 都已获授权，自动同步不绕过白名单。

| API ID | 方法及路径 | 用途 |
| --- | --- | --- |
| `ingest.settings` | `GET /internal/v1/ingest/settings` | 读取实际同步间隔及批次上限 |
| `ingest.entities` | `POST /internal/v1/ingest/entities` | 正式发送测试账号摘要及统计 |
| `ingest.checkpoints` | `POST /internal/v1/ingest/checkpoints` | 上报真实送达和积压状态 |

Business → Client 继续使用既有账号列表/详情反读授权。不要用通信检查成功或证书有效代替这些 API 的授权检查。

### 容器启用要求

镜像已包含自动同步源文件，但现有容器不会自动启用。需另行授权重建镜像、调整 `targets.v1.auto_sync` 配置并重建容器。原只读 `/config` 不能保存状态，必须增加持久可写挂载，例如宿主机专用目录挂到 `/state`。镜像以 `65532:65532` 运行，预先将该目录交给此 UID/GID 并限制为 `0700`；状态和锁文件仅供该服务访问。保留已有 `/config`、`/run/business.token`、网络及反读端口挂载，不把凭据写入状态文件。

当前 qa50 多目标配置应仅给 v1 增加 `auto_sync`，保留 v1 的通信节点出站 `http://127.0.0.1:18290` 与反读监听 `127.0.0.1:18291`；v0 保持未配置自动同步。首次启用会创建一组明确标记 `[Gin 假数据]` 的账号，并正式写入测试 Business。部署前备份原配置及镜像引用；后续升级/回滚均保留 `/state`，不要回滚到不能读取现有状态版本的发送器后重新启用另一份状态。

本次能力只补齐 Gin 测试 Client 的 settings、entities 与 checkpoints。真实 Client 的生产事务、统计聚合和可靠发送器仍需独立实现，不因此声称已经完成业务 Client 全链路。

### 本地验证

```sh
cd /Users/markqin/xb-project/xyuno-remake/tools/gin-test-server
GOCACHE=/private/tmp/xyuno-gin-go-cache go test -race ./...
bun run verify-business.ts
```

Go 测试覆盖配置首次读取与间隔修改、逐项拒绝及连续水位、未知回执原内容恢复、403 后授权恢复、checkpoint 失败、批次限制、持久写入失败、状态独占和未启用目标。`verify-business.ts` 使用新建隔离 PostgreSQL、真实 Business 接收及状态处理器和真实 Gin 进程，验证手动 dry-run、自动账号反读、两条健康流以及进程重启恢复，结束后清理隔离库和进程。
