# 通信节点的启动与验收

每个受管的 Business Admin 或 Client Server 实例部署一个节点进程。入口为 `node main.mjs /etc/xyuno/communication/node.json`。运行环境为 Node.js 22 或以上版本，使用内置 HTTP、HTTPS 和 TLS 模块。可用 `node --test wire.test.mjs dynamic-profile.test.mjs` 在回环端口上验证，测试需要可执行的 OpenSSL。节点不连接业务数据库。

整链路测试需先在 `service-admin-server` 和 `xinyuzhou-api` 运行各自的 `bun run build`，设置 `XINYUZHOU_TEST_PG_BIN` 指向本机 PostgreSQL 工具目录，再运行 `node --test full-stack.test.mjs`。测试创建独立临时数据库，使用真实管理 API、控制监听、两个节点进程与两端应用内部 listener，通过默认后台生成、下载独立数据／控制密钥和证书、实际运行 `configure.sh` 完成接入，再验证两方向发布和控制面失联后的准入差异。本轮 1/1 通过：独立私钥为 0600，当前指纹心跳生效，双方向激活；断控制超过 31 秒后运行中节点转发 200，重启后 503，临时材料已清理。此验证不代表用户实际 Client 已签发、安装或启用。

## Client 默认接入

管理页面在宽版接入弹窗中按“服务配置 → 证书准备 → 安装联机 → 测试与启用”依次推进，数字不能点击跳步。证书默认使用后台生成：显式点击后，由对应 CA 签发两份独立密钥身份，并下载 `.tar.gz` 部署包。包中含 `data.key`、`control.key`、各自公开证书／链和 CA、`configure.sh` 及说明，不含 CA 私钥或应用 Bearer。

服务端私钥仅短期保存在受保护交付目录（0700，文件 0600），默认有效期 30 分钟；原生成管理员可在有效期内重新下载以处理传输中断。同键找回原包，有效包复用；目标、配置或当前证书关联变化后旧包不可交付。过期清理服务端临时材料，已联机或启用的身份不能通过重新生成静默轮换。CA、控制地址与交付存储的配置见[管理服务手册](../service-admin-server/SERVICE_CONNECTIONS.md)。

将包通过受保护通道放到 Client 并解到受保护材料目录，保留私钥 0600。设置实际既有应用端口 `CLIENT_INTERNAL_PORT`、本机出站代理端口 `CLIENT_OUTBOUND_PORT`、材料绝对目录 `MATERIAL_DIR` 和既有受保护 `TOKEN_FILE`，运行 `sh ./configure.sh`。脚本校验材料、端口与权限，以 0600 且不覆盖方式写出 `communication-node.json`，然后按输出命令启动节点。下载、解包或生成配置都不会自动启动服务、生成应用凭据或启用业务转发。

只有明确选择“上传文件”才显示手动 CSR／已有证书控件；选文件不发请求，点击上传才提交，上传不接受私钥。此模式保留本机 CSR 生成脚本，普通下载文件 0644 可直接通过 shell 解释运行，例如 `sh ./192.168.2.2-generate-csr.sh`，无需 `sudo` 或 `chmod`。脚本生成两份独立私钥和 CSR，拒绝覆盖已有私钥。手动流程下载公开证书、CA 与原公开安装配置，组合本机私钥使用；公开包不含私钥。

第三步“安装联机”只确认当前两份证书有效、当前控制指纹经 mTLS 认证且心跳小于 30 秒，`installation.data_plane_verified` 始终为 `false`。数据证书加载、数据监听端口和应用凭据由第四步真实通信测试验证；两方向均 `converged` 才完成。远程 Client 必须能到达安装配置中的 Admin 控制地址，开发回环 `127.0.0.1` 不可用于跨机回连。

## 部署文件

以下示例保留兼容的静态 `profiles` 格式，展示 Business 节点接入 Business → Client 单方向的文件结构。地址、指纹、私钥文件、Bearer 文件和监听端口由部署通道配置。替换示例网络和指纹值后启动。静态 `profile` 的 `bindings` 按 `node_id` 排序，`endpoint_refs` 按字典序排序；登记有证书公开元信息时也要保留。后台新建和编辑配置时，节点从控制命令接收公开配置快照，按本地已登记资产解析和检查，不要求预先写入同名 `profiles` 或重启节点。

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

新部署也可用独立的 `assets` 替代完整静态 `profiles`。保留上面的 `identities`、`trust`、`credentials`、`timeouts` 和 `listeners`，将 Business 节点的 `profiles` 设为 `{}` 并登记：

```json
{
  "assets": {
    "peers": {
      "business-to-client": [
        { "node_id": "client-01", "endpoint_ref": "client-ingress-v1", "address": "192.0.2.12", "port": 9444, "candidate_port": 9445,
          "servername": "client-01.staging.example", "fingerprint": "<客户端数据面证书 SHA-256 小写连续十六进制>" }
      ]
    },
    "endpoint_refs": { "business-to-client": ["client-ingress-v1"] }
  },
  "profiles": {}
}
```

以上手写兼容配置中，Client 在该方向的 `assets.peers` 登记允许来访的 Business 身份，在 `assets.endpoint_refs.business-to-client` 登记自己的 `client-ingress-v1`，并设置 `assets.candidate_ports.business-to-client: 9445`。每个接收方向只登记一个独立候选端口。旧格式 `profiles` 中的端点、对端及候选端口也作为兼容资产；同一节点或候选监听解析出互相冲突的值时拒绝候选检查。默认 Client 接入由生成的配置和控制命令动态端点完成组合，无须用户手填这些引用或逐个部署完整 profile。

公开快照包含内部环境与方向、配置及 Client 展示名称、节点角色、版本化材料引用、证书公开元信息，以及可选的 `endpoints` 公开 IP、服务端口、TLS 名称、候选端口和数字超时。用户界面不需要填写内部环境或方向。控制命令不接受 URL、证书私钥或材料路径。节点把通过本地材料校验的配置和解析出的公开对端清单按 digest 写入受保护日志；同名配置编辑后生成新的 digest，历史版本继续独立恢复。恢复已选版本时仍核对当前本地信任资产；已删除或改写的资产不能由日志绕过。已测试 digest 不能被重新解释成不同资产，候选监听可在同一端口切换至新 digest，且始终不转发业务。后台可登记新的 Client IP、端口、TLS 名称与超时；节点通过独立 mTLS 控制通道接收冻结的 `endpoints`，校验证书指纹和地址边界后实际拨号，不要求预置 Client IP。接收端发布的服务/候选端口仍须与安装配置相符；安全材料文件、CA 信任及应用凭据通过 Client 本机安装。

Business 的 `ADMIN_CLIENT_ORIGIN` 指向本机 `http://127.0.0.1:18091`。后台为反方向组合 `client-to-business` profile 和节点角色，Client 的 `CASE_ARCHIVE_BUSINESS_ORIGIN` 指向其本机出站监听，Business 的 `application_port` 对应 `CASE_ARCHIVE_INTERNAL_PORT`（默认 18090）。两方向保留既有服务 Bearer，由部署系统对齐代理与应用的凭据。页面固定使用后端凭据引用，不要求用户选择或填写 Bearer，生成部署包也不包含应用 Token。

当两个方向使用同一个公开凭据引用但实际应用 Bearer 不同时，本机配置可按方向登记凭据文件：

```json
{
  "credentials_by_direction": {
    "business-to-client": { "service-v1": "/etc/xyuno/communication/data/client-in.token" },
    "client-to-business": { "service-v1": "/etc/xyuno/communication/data/business-in.token" }
  }
}
```

该方向已登记映射时，节点只查找其中与 `credential_ref` 对应的文件；缺失引用、文件权限错误或无效内容均拒绝加载，不回退至其他凭据。未登记该方向映射时继续兼容原 `credentials[credential_ref]`。方向映射只接受本机部署配置，不接受控制命令下发路径；实际凭据内容仍计入已测试材料摘要，改动后不能沿用已确认版本。

独立控制面必须登记对应节点的控制证书指纹，节点固定连接配置中的 IP，并验证控制证书的链、SNI 主机名及指纹。应用与控制面使用各自证书及信任包。私钥和凭据文件权限设为 0600 或 0400，状态目录设为 0700。每个副本使用自己的本地持久卷和固定监听地址。目录中包含已确认选择、按 digest 保存的公开配置快照、阶段、命令回执和用于核对已测试材料的本地摘要，应作为该节点的受保护状态备份。将材料安装到新版本路径并重新登记引用，避免原地覆盖已测试的文件。节点在启动时读取本地资产和材料映射，新增这些映射后通过部署通道有序重启节点；通过后台组合既有资产的新 profile 随命令下发并持久化，无需重启。

## 运行顺序

1. 节点启动正式监听，并从本地日志恢复已确认的配置选择。重新收到控制面准入清单并通过本节点正式探针后才开放业务。无首个配置时正式入口拒绝转发。
2. 节点每两秒通过独立 mTLS 控制监听拉取限定动作及该版本的公开 `profile` 快照，核对命令 digest、方向和本地资产引用后解析；旧的不带快照的命令仍按本地静态 profile 处理。接收节点先在候选端口核对本地应用的 Bearer 和协议。调用节点逐个访问所有候选接收节点，核对证书、随机 challenge、环境、方向和配置摘要。接收节点每个方向最多保留一份候选探针，使用相同端口的新候选原子替换旧候选。候选端口只接受协议检查。
3. prepare 核对实际运行基线、材料和候选路径；activate 再次核对基线与已准备的材料。节点在切换前持久化意图，加载成功后原子记录选择及回执。节点核实读当前运行实例与监听，重复命令返回原回执。崩溃后未完成的意图保持未决，直至收到核实动作。新的 epoch 阻挡旧的变更动作。
4. 正式探针先验证已加载版本。控制面将全体目标节点确认一致的版本放入准入清单。新请求使用当前准入的确定版本，每次选一个已登记接收节点，按轮询选择，单次发出。新版本加载到全体正式检查和准入清单下发之间存在窗口，调用可能收到服务暂不可用。单节点每版本登记一个证书指纹，更换身份和材料应安排维护窗口。
5. 控制通道中断时，持续运行且已通过准入的节点继续使用本进程最后确认的版本。进程重启、版本变化或明确收到撤销准入时关闭新业务，核实控制面授权并再做正式探针后放行。普通版本切换允许已转发请求完成。紧急撤销目前使用独立部署通道停止对应节点进程、撤销访问并重新登记，新旧活动连接随进程停止，控制页面无自动一键吊销。这些步骤中的业务结果仍由原调用方按既有机制核实。

`connect_timeout_ms` 限制建立连接和 TLS 握手的时间；`request_timeout_ms` 在请求上传结束后限制响应空闲时间，每次响应数据刷新，不给持续传输的流设总时长。超时销毁当前连接并沿用原调用方的传输失败/结果未知处理，不自动重发业务。旧的未带数字预算的静态配置保留原有行为。

安装页的普通应用诊断在正式接收端发送不带 challenge/digest 的空体 `POST /internal/v1/communication-check`。节点只在已准入、来访 mTLS 证书及名称匹配登记对端、Bearer 与该方向本机凭据一致时，单次透传应用的真实 HTTP 状态与响应；后台继续验证应用的服务身份和协议。该诊断不受业务 API 清单限制。候选端口拒绝普通诊断；带任一 challenge/digest 头的请求仍走完整挑战校验，不回退为普通探针。

多台 Client 服务器共享同一个 Client 数据库，只用于高可用，彼此可以互换，出站节点在已登记的 Client 之间轮询。接收节点删除请求自带的 `X-Xyuno-Peer-Node`，按已验证的 mTLS 对端写入发送方节点 ID，仅供审计，不作为数据归属依据。

原业务请求的 Bearer、actor、租户、幂等字段、方法、查询和正文随流传递，继续由应用判断授权。探针读取的是部署给代理的凭据；上线验收仍须核对业务调用进程自身启动时载入的凭据版本。控制后台和节点不保存或转换业务响应正文。运行期间可保留节点命令 ID、结果类别及本地错误类别用于诊断，避免采集应用正文和凭据。
