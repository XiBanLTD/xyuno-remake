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
