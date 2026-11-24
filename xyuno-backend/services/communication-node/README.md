# 通信节点的启动与验收

每个受管的 Business Admin 或 Client Server 实例部署一个节点进程。入口为 `node main.mjs /etc/xyuno/communication/node.json`。运行环境为 Node.js 22 或以上版本，使用内置 HTTP、HTTPS 和 TLS 模块。可用 `node --test wire.test.mjs` 在回环端口上验证，测试需要可执行的 OpenSSL。节点不连接业务数据库。

整链路测试需先在 `service-admin-server` 和 `xinyuzhou-api` 运行各自的 `bun run build`，设置 `XINYUZHOU_TEST_PG_BIN` 指向本机 PostgreSQL 工具目录，再运行 `node --test full-stack.test.mjs`。测试创建独立临时数据库，使用真实管理 API、控制监听、两个节点进程与两端应用内部 listener，并验证控制面失联后运行中节点和重新启动节点的准入差异。

## 部署文件

以下示例是 Business 节点接入 Business → Client 单方向的文件结构。地址、指纹、私钥文件、Bearer 文件和端口都由部署通道配置。替换示例网络和指纹值后启动。控制后台和两个节点的 `profile` 必须采用同一份规范化对象，`bindings` 按 `node_id` 排序，`endpoint_refs` 按字典序排序。登记有证书公开元信息时也要保留。

```json
{
  "service": "business",
  "environment": "staging",
  "node_id": "business-01",
  "state_dir": "/var/lib/xyuno/business-01-communication",
  "control": {
    "address": "192.0.2.10", "port": 9443, "servername": "control.staging.example",
    "fingerprint": "<控制面监听证书 SHA-256 小写连续十六进制>",
    "cert": "/etc/xyuno/communication/control/business-01.pem",
    "key": "/etc/xyuno/communication/control/business-01.key",
    "ca": "/etc/xyuno/communication/control/ca.pem"
  },
  "listeners": { "business-to-client": { "port": 18091 } },
  "identities": {
    "business-cert-v1": { "cert": "/etc/xyuno/communication/data/business-01.pem", "key": "/etc/xyuno/communication/data/business-01.key" }
  },
  "trust": { "staging-ca-v1": "/etc/xyuno/communication/data/ca.pem" },
  "credentials": { "admin-client-v1": "/etc/xyuno/communication/data/admin-client.token" },
  "timeouts": { "probe-v1": 5000 },
  "profiles": {
    "admin-client-v1": {
      "profile": {
        "environment": "staging", "direction": "business-to-client", "profile_id": "admin-client-v1", "label": "运营到客户端",
        "endpoint_refs": ["client-ingress-v1"], "timeout_profile_ref": "probe-v1",
        "bindings": [
          { "node_id": "business-01", "role": "caller", "certificate_ref": "business-cert-v1", "trust_ref": "staging-ca-v1", "credential_ref": "admin-client-v1" },
          { "node_id": "client-01", "role": "receiver", "certificate_ref": "client-cert-v1", "trust_ref": "staging-ca-v1", "credential_ref": "admin-client-v1" }
        ]
      },
      "peers": [
        { "node_id": "client-01", "endpoint_ref": "client-ingress-v1", "address": "192.0.2.12", "port": 9444, "candidate_port": 9445,
          "servername": "client-01.staging.example", "fingerprint": "<客户端数据面证书 SHA-256 小写连续十六进制>" }
      ]
    }
  }
}
```

Client 侧将 `service` 设为 `client`，并填写自己的 `node_id`、控制证书、独占状态目录和数据面证书。对于相同的 `profile`，其对端列表登记 Business 调用节点的身份，字段为 `node_id/address/port/servername/fingerprint`。接收端只使用这组对端的证书指纹和名称鉴别来访者，固定配置 `listeners.business-to-client = {"address":"192.0.2.12","port":9444,"application_port":18089}`，在 `profiles.admin-client-v1` 下设置 `candidate_port: 9445`。本地应用通过 `127.0.0.1:18089` 接收。两个服务进程应与各自代理共享专用网络命名空间，内部应用监听仅绑定回环。外部防火墙只放行登记节点到规定的 TLS 端口。

Business 的 `ADMIN_CLIENT_ORIGIN` 指向本机 `http://127.0.0.1:18091`。反方向另外登记 `client-to-business` 的 profile 和每节点的角色，Client 的 `CASE_ARCHIVE_BUSINESS_ORIGIN` 指向其本机出站监听，Business 的 `application_port` 对应 `CASE_ARCHIVE_INTERNAL_PORT`（默认 18090）。两方向使用各自既有的服务 Bearer。由部署系统为代理和应用分发同一方向的凭据，页面只选择组合引用。

独立控制面必须登记对应节点的控制证书指纹，节点固定连接配置中的 IP，并验证控制证书的链、SNI 主机名及指纹。应用与控制面使用各自证书及信任包。私钥和凭据文件权限设为 0600 或 0400，状态目录设为 0700。每个副本使用自己的本地持久卷和固定监听地址。目录中包含已确认选择、阶段、命令回执和用于核对已测试材料的本地摘要，应作为该节点的受保护状态备份。将材料安装到新版本路径并重新登记引用，避免原地覆盖已测试的文件。节点读取配置清单的时点是启动时，新增材料映射后需要通过部署通道有序重启节点。

## 运行顺序

1. 节点启动正式监听，并从本地日志恢复已确认的配置选择。重新收到控制面准入清单并通过本节点正式探针后才开放业务。无首个配置时正式入口拒绝转发。
2. 节点每两秒通过独立 mTLS 控制监听拉取限定动作。接收节点先在候选端口核对本地应用的 Bearer 和协议。调用节点逐个访问所有候选接收节点，核对证书、随机 challenge、环境、方向和配置摘要。接收节点每个方向最多保留一份候选探针，使用相同端口的新候选原子替换旧候选。候选端口只接受协议检查。
3. prepare 核对实际运行基线、材料和候选路径；activate 再次核对基线与已准备的材料。节点在切换前持久化意图，加载成功后原子记录选择及回执。节点核实读当前运行实例与监听，重复命令返回原回执。崩溃后未完成的意图保持未决，直至收到核实动作。新的 epoch 阻挡旧的变更动作。
4. 正式探针先验证已加载版本。控制面将全体目标节点确认一致的版本放入准入清单。新请求使用当前准入的确定版本，每次选一个已登记接收节点，按轮询选择，单次发出。新版本加载到全体正式检查和准入清单下发之间存在窗口，调用可能收到服务暂不可用。单节点每版本登记一个证书指纹，更换身份和材料应安排维护窗口。
5. 控制通道中断时，持续运行且已通过准入的节点继续使用本进程最后确认的版本。进程重启、版本变化或明确收到撤销准入时关闭新业务，核实控制面授权并再做正式探针后放行。普通版本切换允许已转发请求完成。紧急撤销目前使用独立部署通道停止对应节点进程、撤销访问并重新登记，新旧活动连接随进程停止，控制页面无自动一键吊销。这些步骤中的业务结果仍由原调用方按既有机制核实。

原业务请求的 Bearer、actor、租户、幂等字段、方法、查询和正文随流传递，继续由应用判断授权。探针读取的是部署给代理的凭据；上线验收仍须核对业务调用进程自身启动时载入的凭据版本。控制后台和节点不保存或转换业务响应正文。运行期间可保留节点命令 ID、结果类别及本地错误类别用于诊断，避免采集应用正文和凭据。
