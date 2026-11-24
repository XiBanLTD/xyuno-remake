# Service Admin 通信配置接入

适用于平台超级管理员管理 Business → Client 和 Client → Business 两条独立连接。配置属于 Service Admin 管理库。管理端保存期望版本、实际节点回报、历史版本、操作与请求回执。每个方向在每个环境中有一条逻辑连接，一个连接可以绑定多个调用节点和接收节点。

## 首次安装

1. 在目标 Service Admin 数据库执行 `SERVICE_ADMIN_CONFIG=/path/to/config.json bun run migrate:service-connections`。这一步增加通信元数据表。运行中的 API 和节点不会自动创建表。
2. 通过部署系统预置节点身份、信任包、每方向 Bearer、固定地址和监听端口。每个节点使用独立的控制证书与数据面证书，控制端登记其控制证书指纹。管理端配置文件增加下述 `serviceConnections` 字段。管理 API 与独立控制进程都从这个配置读取同一目录及同一 PG 连接。
3. 启动 Service Admin 管理进程，再单独启动 `SERVICE_ADMIN_CONFIG=/path/to/config.json bun run connection-control`。源码环境用 Bun 构建入口后启动 Node；发布包通过相同命令运行已打包入口。控制监听要求 Node.js 22 或更新版本，可直接从发布包启动 `SERVICE_ADMIN_CONFIG=/path/to/config.json node connection-control.mjs`。独立控制端口只向登记节点开放。
4. 启动两个方向的受管节点。业务调用端指向其独占的回环代理端口，接收端业务监听也绑定回环。节点的地址和证书目录由部署系统维护。仅对管理端开放 `/platform-api/service-connections`。节点入口使用独立端口上的 `/internal/v1/service-connection-agent/`。[节点配置与启动手册](../communication-node/README.md)
5. 使用真实超级管理员会话登录 Service Admin，选环境、方向及登记组合，保存候选版本。等待所需节点上线，然后测试并发布。节点按两秒间隔拉取命令，服务端对每个节点单独验证控制证书指纹。调用端候选探针等待全部接收端候选就绪。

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

目录示例中的两个控制证书指纹须换成部署系统为对应节点签发的证书指纹。目录文件只存可公开的绑定元数据。每个 profile 的作用域包含环境、方向、节点绑定、已登记端点、超时与材料版本。各节点预置同一份规范化 profile，并将公开引用映射到其本机受保护材料。更新目录或新版本材料映射后有序重启相关配置进程。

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

## 发布与故障核实

发布操作在数据库中先落盘，再向具体节点下发 prepare。所有节点准备好后，服务端先让接收端激活，确认后再让调用端激活。两端检查正式路径通过后，`last_converged_revision` 才推进。节点通过控制端返回的准入清单重新验证实际加载版本后开放业务。准备失败时清理暂存材料，清理结果未知则保持原操作受保护。切换过程中业务调用可能暂时不可用。

管理写操作使用当前会话 actor、环境、操作类别及 `Idempotency-Key` 保存回执。浏览器丢响应时按原键查询，若原请求仍在途，使用相同键和参数重送。存在部分生效或结果未知的发布时，读取原操作并执行核实。节点报告证明哪些节点仍在基线后，管理员可以续行。恢复时先复制已确认一致的历史版本为新草稿并测试，再关联原操作与来源版本。服务端在每次派发前重验执行授权，已撤权用户不能继续派发变更。

证书签发、材料安装、紧急撤销与单 Bearer 的维护轮换通过独立部署流程完成。普通配置编辑拒绝移除已生效节点、改变其角色或修改其服务凭据引用。每节点每版本仅登记一个证书指纹。换证须安排维护窗口，预置新版本、测试、切换并确认各节点准入，再收回旧身份。切换期间可能短暂返回 `503`。自动双指纹平滑轮换仍待实现。具体暂停、排空、核实原业务结果及紧急停用步骤见[通信架构规格](../../../docs/SERVICE_COMMUNICATION_CONFIGURATION_ARCHITECTURE.md)。

## 隔离验证

在 `xyuno-backend/services/service-admin-server` 下运行 `bun run check`、`bun run build`。指定隔离测试 PostgreSQL 工具目录 `XINYUZHOU_TEST_PG_BIN` 后执行 `bun test tests/connection-control.test.ts tests/service-connections.test.ts`。主机已有专用测试集群时可设置 `XINYUZHOU_TEST_PG_SOCKET`，帮助程序会创建并回收独立随机数据库。控制监听测试临时签发 CA 与节点证书，覆盖无证书、错误域名、同 CA 未登记节点、管理权限及跨站请求。
