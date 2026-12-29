# Service Admin 通信配置接入

平台超级管理员在 Business 管理端“服务间通信”中管理 Client，当前 Admin 与环境由后端固定补入。页面按四步配置，后端编排 Business → Client 和 Client → Business 两条独立连接；每环境每方向一条逻辑连接，可包含多个 Client。配置属于 Service Admin 管理库，保存期望版本、实际节点回报、历史版本、操作与请求回执。

## 首次安装

1. 在目标 Service Admin 数据库执行 `SERVICE_ADMIN_CONFIG=/path/to/config.json bun run migrate:service-connections`，应用通信元数据、接入资产、控制心跳认证指纹及 API 授权迁移（006–009）。运行中的 API 和节点不会自动创建表。
2. 通过部署系统准备当前 Admin 固定身份、独立数据／控制 CA、既有应用 Bearer、可达控制地址和监听。配置 `serviceConnections` 的 `adminNodeId`／`adminBindings`、`environment`、`credentialRef`、`bootstrap`、`onboarding`／`controlOnboarding` 和受保护 `certificateDelivery` 目录。管理 API 与独立控制进程读取同一管理配置及 PG 库。Client 的独立数据／控制私钥和证书可由后台生成并下载，或由部署人员本机生成 CSR 后上传；应用 Bearer 不由该功能生成。
3. 启动 Service Admin 管理进程，再单独启动 `SERVICE_ADMIN_CONFIG=/path/to/config.json bun run connection-control`。源码环境用 Bun 构建入口后启动 Node；发布包通过相同命令运行已打包入口。控制监听要求 Node.js 22 或更新版本，可直接从发布包启动 `SERVICE_ADMIN_CONFIG=/path/to/config.json node connection-control.mjs`。独立控制端口只向登记节点开放。容器部署用 `deploy/containers/compose.yaml` 的 `connection-control` 服务（profile `connection-control`，镜像和 `SERVICE_ADMIN_CONFIG` 与 `service-admin` 相同，启动顺序在其后）：配置里的 `listener.host` 写 `0.0.0.0`，`certFile`、`keyFile`、`agentCaFile` 指向 `/etc/xyuno/service-connections/` 下的文件，该目录由 `XYUNO_CONNECTION_CONTROL_TLS_DIR` 只读挂入；`XYUNO_CONNECTION_CONTROL_PUBLISH` 按 `host_ip:host_port:container_port` 发布，容器端口须与 `listener.port` 一致，宿主端口只对登记节点开放。启动命令 `docker compose --profile connection-control up connection-control`。`deploy/versions/compose.v1.yaml` 未包含该服务。
4. 使用真实超级管理员会话进入“服务间通信”，保存 Client 的 IP、端口、TLS 名称及超时。证书默认选择后台生成，点击后取得含独立私钥的部署包；只有显式选上传并提交才上传公开 CSR／证书。完整接入流程在宽弹窗中，依次完成服务配置、证书、安装联机、测试启用，数字不能点击跳步。
5. 在 Client 本机安装部署包，指定实际应用端口和受保护 `TOKEN_FILE`，启动受管节点；当前 Admin 节点也须部署就绪。调用端指向独占回环代理，接收端业务监听绑定回环。浏览器配置 API 为 `/api/service-connections`，前端代理／适配保持其管理鉴权；节点入口使用独立端口上的 `/internal/v1/service-connection-agent/`。节点每两秒拉取命令，服务端核对实际控制证书指纹。第三步仅确认当前控制身份在线，第四步才验证数据监听、应用凭据并完成双方向测试／启用。[节点配置与启动手册](../communication-node/README.md)

```json
{
  "serviceConnections": {
    "catalogFile": "/etc/xyuno/service-connections/catalog.json",
    "listener": {
      "host": "192.0.2.10",
      "port": 9443,
      "certFile": "/etc/xyuno/service-connections/control.pem",
      "keyFile": "/etc/xyuno/service-connections/control.key",
      "agentCaFile": "/etc/xyuno/service-connections/agents-ca.pem"
    }
  }
}
```

上面是独立控制监听配置片段，须与当前 Admin、双 CA 和自举配置合并。下面的 catalog 为兼容静态示例，指纹须替换为对应证书的真实指纹；新 Client 可由管理 API 动态登记，无须逐个预写 IP 或完整 profile。目录只保存公开绑定元数据；节点从控制命令取得公开 profile 快照，并将材料引用映射到本机受保护文件。更新本机材料映射后仍需有序重启相关节点。

```json
{
  "nodes": [
    {"node_id":"business-01","environment":"staging","fingerprint256":"<Business 控制证书 SHA-256>"},
    {"node_id":"client-01","environment":"staging","fingerprint256":"<Client 控制证书 SHA-256>"}
  ],
  "profiles": [{
    "environment":"staging","direction":"business-to-client","profile_id":"admin-client-v1",
    "label":"运营到客户端","endpoint_refs":["client-ingress-v1"],"timeout_profile_ref":"probe-v1",
    "bindings":[
      {"node_id":"business-01","role":"caller","certificate_ref":"business-cert-v1","trust_ref":"staging-ca-v1","credential_ref":"admin-client-v1"},
      {"node_id":"client-01","role":"receiver","certificate_ref":"client-cert-v1","trust_ref":"staging-ca-v1","credential_ref":"admin-client-v1"}
    ]
  }]
}
```

绑定可附 `certificate`，字段为 `issuer`、`serial`、`fingerprint256`、`not_before`、`not_after`、`revoked`。日期使用 UTC ISO 时间。当这些字段缺失时，页面只能显示公开引用；真实节点在检查时仍须验证本机证书、对端身份和链。注册的组合暴露 `executor_ready`，表示所需节点在最近 30 秒内已访问独立控制监听。测试通过只对该版本、材料和节点集合有效，有效期十分钟。

## 后台生成与短期交付

在已有 `serviceConnections` 配置中增加 `certificateDelivery: { "directory": "/var/lib/xyuno/service-connections/certificate-delivery" }`，并配置 `onboarding.ca` 与 `controlOnboarding.ca` 各自的 `certFile`、`keyFile` 和所需链／信任引用。交付目录必须是绝对路径、权限 0700，文件 0600；OpenSSL 和 tar 必须可执行。默认保留 30 分钟，页面以返回的 `expires_at` 为准。到期清理文件，进程重启恢复到期清理计划；目录不能作为公开静态文件目录。

`POST /api/service-connections/clients/:id/certificates/generate` 接收 `{}` 和 `Idempotency-Key`。能力由全局 `certificate_generation` 与当前 Client `certificate_generation.allowed/reason` 共同确定。生成两份独立密钥，由对应 CA 签发；JSON、数据库、日志与 sessionStorage 只处理公开参数和元数据。私钥仅保存在该受保护短期目录，经二进制部署包交付。

`GET /api/service-connections/clients/:id/download?file=generated&delivery_id=…` 要求有效管理鉴权及原生成 actor。tar 包含两份私钥、对应证书／链、CA、`configure.sh` 与公开说明，不含 CA 私钥或应用 Bearer。有效期内可断流重下同一包；同键恢复原生成结果，有效包复用，不静默轮换已在线或启用的身份。目标、配置或当前证书关联变化时拒绝交付旧包。到期保留公开证书记录，重新生成仍须满足当前身份策略。

手动上传方式保留公开 CSR／证书签发与导入，以及公开证书／链／CA 下载。文件选择不触发请求，必须点击上传；禁止上传私钥。仅在此模式提供本机 CSR 脚本，例如 `sh ./192.168.2.2-generate-csr.sh`，下载文件 0644 即可，无需 `sudo` 或 `chmod`。部署包与公开安装脚本都必须使用实际应用端口和既有受保护 `TOKEN_FILE`，不会替用户生成服务凭据。

Client `installation.ready` 仅检查两份当前证书有效、实际认证控制指纹匹配、心跳小于 30 秒，返回 `verification: 'current-control-identity'` 与 `data_plane_verified: false`。下载成功不等于安装完成，控制在线不等于应用认证或数据端口验证通过。

## 发布与故障核实

发布操作在数据库中先落盘，再向具体节点下发 prepare。所有节点准备好后，服务端先让接收端激活，确认后再让调用端激活。两端检查正式路径通过后，`last_converged_revision` 才推进。节点通过控制端返回的准入清单重新验证实际加载版本后开放业务。准备失败时清理暂存材料，清理结果未知则保持原操作受保护。切换过程中业务调用可能暂时不可用。

管理写操作使用当前会话 actor、环境、操作类别及 `Idempotency-Key` 保存回执。浏览器丢响应时按原键查询，若原请求仍在途，使用相同键和参数重送。存在部分生效或结果未知的发布时，读取原操作并执行核实。节点报告证明哪些节点仍在基线后，管理员可以续行。恢复时先复制已确认一致的历史版本为新草稿并测试，再关联原操作与来源版本。服务端在每次派发前重验执行授权，已撤权用户不能继续派发变更。

首次 Client 证书可后台生成，或通过公开 CSR 签发／导入；材料安装、在线身份轮换、紧急撤销与单 Bearer 的维护轮换仍需独立部署流程。普通配置编辑拒绝移除已生效节点、改变其角色或修改其服务凭据引用。每节点每版本仅登记一个证书指纹。换证须安排维护窗口，预置新版本、测试、切换并确认各节点准入，再收回旧身份。切换期间可能短暂返回 `503`。自动双指纹平滑轮换仍待实现。具体暂停、排空、核实原业务结果及紧急停用步骤见[通信架构规格](../../../docs/SERVICE_COMMUNICATION_CONFIGURATION_ARCHITECTURE.md)。

## 隔离验证

在 `xyuno-backend/services/service-admin-server` 下运行 `bun run check`、`bun run build`。指定隔离测试 PostgreSQL 工具目录 `XINYUZHOU_TEST_PG_BIN` 后执行 `bun test tests/connection-control.test.ts tests/service-connections.test.ts`。主机已有专用测试集群时可设置 `XINYUZHOU_TEST_PG_SOCKET`，帮助程序会创建并回收独立随机数据库。控制监听测试临时签发 CA 与节点证书，覆盖无证书、错误域名、同 CA 未登记节点、管理权限及跨站请求。

生成与交付专项为 `tests/client-certificate-generation.test.ts`、`tests/certificate-delivery.test.ts`，检查同 actor、同键恢复、有效包复用、禁止直接轮换已安装身份、私钥不进入 JSON、重下及到期清理。本轮通信 8 项测试和 TypeScript 检查通过，真实隔离全栈 1/1 通过；本地已配置交付目录并重启 API／控制进程，ready 为 200，本地服务更新完成当时交付目录为 0 项。自动验证未对用户实际 Client 执行签发或启用，也未执行生产部署。
