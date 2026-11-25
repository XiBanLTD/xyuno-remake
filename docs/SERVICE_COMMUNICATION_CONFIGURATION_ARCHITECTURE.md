# 服务间通信配置架构设计

更新：2026-11-24。本文依据当前 Client 接入、管理 API、证书适配器和原生 Node 通信节点实现，承接[业务规格](SERVICE_COMMUNICATION_CONFIGURATION_SPEC.md)。原有环境、方向、mTLS、CAS、幂等与未知结果保护保留在后端，用户不再填写这些内部对象。

## 1. 组件与调用路径

```mermaid
flowchart LR
  UI["Business 5175 · Client 服务配置"] --> API["Service Admin 管理 API"]
  API --> CLIENT["单 Client 接入编排"]
  CLIENT --> ONBOARD["诊断 / 后台生成 / CSR 签发 / 公开链导入"]
  ONBOARD --> DELIVERY["受保护短期私钥交付目录"]
  CLIENT --> RELEASE["内部双方向版本与操作"]
  ONBOARD --> DB["Service Admin PostgreSQL"]
  RELEASE --> DB
  CONTROL["独立 Node mTLS 控制监听"] --> DB
  BN["固定 Admin 通信节点"] -->|"拉取 / 回报"| CONTROL
  CN["Client 通信节点"] -->|"拉取 / 回报"| CONTROL
  BN <-->|"业务 HTTPS + mTLS"| CN
  BN --> BA["Business 本机 HTTP"]
  CN --> CA["Client 本机 HTTP"]
```

管理 API 与独立控制进程共享 Service Admin 管理库。API 负责管理认证、同源检查和平台超级管理员授权；业务层通过仓储与接入端口编排；数据层保存配置、资产、原请求和节点状态；基础设施适配器执行固定网络探测和 OpenSSL 操作。外部网络／签发操作在持久意图提交后进行，不占数据库事务等待。

浏览器使用 `/api/service-connections/clients` 管理单 Client。`ConnectionClients` 自动使用部署环境和当前 Admin，内部组合全部已登记 Client，分别驱动 `business-to-client` 与 `client-to-business`。旧 catalog、profile 和逐方向 API 继续服务底层及兼容调用，不是当前页面要求用户填写的表单。

节点只执行受限协议动作，不接受页面 shell 命令、任意路径或任意 URL。下载安装脚本是部署人员在 Client 本机明确执行的接入步骤，不是浏览器远程执行命令。既有业务 Bearer、actor、租户、资源及幂等字段随原请求传递，由应用继续授权。

## 2. 后端配置数据模型

### 2.1 Client 与接入资产

接入资产使用 `client / diagnostic / certificate` 类型，保存在通信专用表，迁移入口为 `006-service-connections.sql` 和 `007-service-connection-assets.sql`。`008-service-connection-agent-identity.sql` 为节点心跳增加实际认证的 `control_fingerprint256`，用于当前控制身份联机判断。不写 Client 业务库或 Business 案卷库。

| 对象 | 主要内容 |
|---|---|
| Client | 服务端 `id`、`node_id`、部署环境、创建管理身份；`address`、`port`、`servername`、`candidate_port`、`description`、数字超时和 `control_version` |
| Client 材料 | `data_certificate_id`、`control_certificate_id`，指向当前独立数据与控制公开证书；历史证书记录保留 |
| Client 运行 | `links` 保存两个方向的连接、版本、测试与操作关联；`runs` 保存聚合意图及逐方向子请求；处理中的原请求用于排他 |
| 诊断资产 | 目标快照、ICMP／TCP／TLS／application 分层状态、原因码、说明和耗时 |
| 证书资产 | 公开 leaf／chain／CA、指纹、序列号、签发者、有效期、公钥摘要及内部材料引用，不含私钥或 Bearer |
| 生成交付元数据 | Client 保存交付编号、生成 actor、到期时间、目标及当前证书关联；公开 `certificate_delivery` 仅含 `id / expires_at / status / download_available / reason?`。私钥位于独立受保护目录，不写入该资产或请求 JSON |

Client DTO 的 `installation` 是读时计算的控制联机投影：`ready`、`reason`、`observed_at`、当前 `control_version`、固定 `verification: 'current-control-identity'`、固定 `data_plane_verified: false`，以及 `certificates_ready`。`ready` 要求当前数据与控制证书均已完成且有效未撤销、心跳记录的认证控制指纹与当前控制证书相同、心跳距现在小于 30 秒。控制监听从已认证 TLS 会话取得指纹，在节点拉取命令时记录，不接受浏览器或节点正文自报指纹作为在线证据。

该投影仅证明当前控制身份在线，不证明本机已加载数据证书、监听端口可用或应用 Bearer 正确；后者仍由实际双方向通信测试确认。前端同时核对投影 `control_version` 与当前 Client 版本，不能把历史在线状态套用到新读取的配置。安装包中的可生成／可安装标记及下载行为均不是 `installation.ready` 的依据。

创建默认服务端口 18443、候选端口 18444、TLS 名称 `xyuno-client`、连接预算 3000 ms、响应空闲预算 10000 ms。更新检查 `control_version`，生成新的配置事实并清除旧链路关联。地址或 TLS 名称变化时解除原证书绑定，地址／端口／名称变化时清除旧诊断，避免旧检查冒充新目标结果。

### 2.2 内部版本与操作

底层每环境每方向一条逻辑连接，版本内容不可变。公开 profile 含固定 Admin 与 Client 绑定、角色、材料引用、公开证书信息及 `endpoints`：IP、服务端口、候选端口、TLS 名称、指纹、连接与响应空闲预算。配置摘要绑定规范化内容，不能将已测摘要重新解释为另一组材料或网络目标。

`desired_revision` 是期望版本；节点 `observed_revision`／digest 是已加载事实；`last_converged_revision` 只在所有节点确认一致并通过正式检查后推进。操作保存 `operation_id`、epoch、目标集、逐节点基线、阶段、结果和版本。原请求记录作用域包括 actor、环境和操作类别，保存参数指纹及首次／最终响应。

当前 Admin 的节点身份与分方向材料由后端固定，用户不能构造另一套 Admin。动态 catalog 从已登记 Client 及成功证书资产补入公开端点、数据材料绑定与控制证书身份；控制监听通过已验证证书指纹识别节点，不相信正文自报身份，也不因为同 CA 签发就放行任意节点。

## 3. 权限、安全与输入边界

全部配置读取、写入、下载、测试、启用及原请求查询都需要现有平台超级管理员管理会话；API 校验管理凭据和同源边界。业务写入与执行前继续校验授权。撤权不改写已发生的事实，也不允许越权查询原结果。

Client 地址要求字面 IPv4／IPv6，固定拨号到该 IP，TLS 名称独立用于身份校验。拒绝未指定、链路本地、元数据、组播等地址；回环仅由显式开发配置开启。端口 1–65535；候选端口与正式端口必须不同；连接预算 100–10000 ms，响应空闲预算 100–120000 ms。页面不提供自由 URL、重定向目标或任意探针路径。

跨机代理和独立控制通道使用 TLS 1.3 与 mTLS，核对受信链、预期名称及登记实例指纹。数据和控制证书及密钥独立。固定 `mtls-proxy-v1` 禁止关闭验证、明文回退、任意转发和代理业务写重试。本地材料路径由节点安装配置映射，不由控制命令指定。

管理 API 请求体上限 64 KiB，CSR／公开证书输入上限 32 KiB；上传接口拒绝私钥。按用户明确授权，默认流程可由后台生成独立节点私钥并通过受鉴权 tar 下载交付；不把私钥写入 JSON、数据库、日志或浏览器会话存储，也不在页面显示私钥正文。公开 DTO 与日志继续脱敏，不记录 Authorization、业务正文或材料下载签名 URL。管理凭据、控制节点身份和应用服务凭据各自保持原职责。

## 4. 配置、测试与启用协议

保存单 Client 不触发节点重载。测试先核对固定 Admin、全部已登记 Client 的独立数据／控制证书及所需材料，再生成两个方向的不可变候选版本。聚合请求先持久记录父意图和各子请求标识，方向逐个执行，不能将一个方向成功显示成双向成功。

每方向沿用原执行协议：

1. 测试绑定 revision／digest、全部节点、端点、身份和材料，结果有效 10 分钟。实际调用节点覆盖全部接收节点；候选监听仅接受固定探针。保存 Client 或管理端诊断成功不能替代该测试。
2. 启用以有效测试和控制记录版本为前置条件，冻结目标集及各节点实际基线，分配更高 epoch。同连接存在未决运行变更时拒绝新操作。
3. 全部 prepare 成功才 activate。节点先持久记录意图，校验摘要和基线，再加载配置并保存回执。重复命令返回原回执；旧 epoch 不能覆盖新版本。
4. 全部节点加载后执行正式路径检查，只有全部一致并通过检查才推进已确认版本及准入。节点已加载但检查失败保留 `verification_failed`；部分生效和 `unknown` 保留逐节点事实及排他保护。
5. 核实查询原操作记录和实际运行状态；仅明确未执行且前置条件仍有效的阶段可以继续。不因超时将未知改为失败，不以新键重发激活或用相反操作绕过。

内部恢复仍须将安全历史内容复制为新草稿、测试该版本、核清原操作，以更高 epoch 和各节点真实基线接续；不能恢复失效材料、明文或业务数据库。当前 Client facade 未实现完整恢复入口，`restorations` 不应被列为页面已交付能力。

节点从控制命令接收 `Command.profile` 公开快照，校验 digest 后解析动态端点和本地材料，并按 digest 持久保存。新增 Client IP 不要求预置同名静态 profile 或预写该 IP；收到的端点仍须通过地址与身份边界。节点自身接收端服务／候选端口必须与本机安装配置一致。旧静态 profile 路径仅保留兼容。

原请求响应丢失后，浏览器按 actor 保存的待确认记录调用 lookup；找不到时使用同键同参数重送。后端同键先返回原记录，同键异体冲突，编辑 CAS 另外防止并发覆盖。保存 Client 与完成父请求响应在同一事务提交；证书／诊断可通过原资产恢复父结果，测试／启用可从原有子请求记录恢复操作关联。未确认时仍保持未知，不重新签发或重做激活猜测结果。

## 5. 诊断、证书与安装

### 5.1 分层诊断

诊断适配器只执行 ICMP、固定目标 TCP、TLS 和 `POST /internal/v1/communication-check`。ping 无回应仍检查 TCP。TCP 不通时 TLS／application 跳过；缺 Admin mTLS 材料时标记不可用。TLS 检查链、名称及已登记指纹；无登记指纹或无应用凭据时不发送应用 Bearer。

应用探针要求预期 Client 身份与 `mtls-proxy-v1` 协议，响应上限 16 KiB。401／403／404、服务端错误、无效 JSON、身份不匹配及证书指纹不一致分别返回有限原因码和脱敏说明，不把它们合并成“网络不通”。这些结果作为诊断资产留在详情，不作为普通接口失败通知替代。

### 5.2 后台生成、CSR 签发与公开链导入

数据与控制分别使用接入适配器及其部署 CA。签发验证 CSR 自签名、SAN 与公钥：RSA 至少 2048 位，或 P-256／P-384；节点证书须为非 CA、有效且同时允许 TLS client/server 用途。SAN 精确绑定 Client TLS 名称和 IP，不允许额外身份。导入公开链也按当前受信 CA、有效期、SAN 和双用途校验。数据与控制相同证书或相同公钥被拒绝。

签发 CA 与其私钥仍由服务端部署提供。默认后台生成流程通过 `ProtectedCertificateDeliveries` 生成两份独立 P-256 私钥及 CSR，再分别使用数据／控制 CA 签发；手动上传仍允许 Client 本机生成私钥后提交公开 CSR，或导入公开链。数据库只保存公开 PEM、链、CA 和元数据。生成或签发结果不明时保留原请求及资产，不能盲目再签发。证书导入不是任意 CA 信任添加入口。

生成接口先持久化 `generating_delivery` 意图和固定交付 ID，文件准备完成后在事务中保存两份公开证书资产、当前绑定、交付元数据及原请求回执。同幂等键恢复同一交付，不重复生成；当前有效包可复用。`capabilities.certificate_generation` 反映双 CA 与交付存储能力，Client 的 `certificate_generation.allowed/reason` 进一步限制当前动作。已联机或已有收敛版本身份禁止用该入口重新生成，必须走维护流程；未决生成结果先核实。

`serviceConnections.certificateDelivery.directory` 必须为受保护绝对目录，目录 0700、生成私钥及交付文件 0600。默认保留 30 分钟，以 `expires_at` 为准；到期清理目录，进程重启后依据清单恢复清理计划。私钥只作为该短期文件及受鉴权二进制归档交付，不嵌入公开 DTO、数据库、日志或 sessionStorage。公开证书记录不随交付文件到期删除。

下载既校验平台管理权限，也要求当前 actor 与原生成 actor 相同，并核对 Client、交付 ID、目标及当前数据／控制证书关联。打包后再次校验权限、身份与 `control_version`，配置变化时拒绝交付旧快照。默认有效期内可因断流重新下载同一包；下载不是自动轮换或立即销毁的信号。到期、已替换或不属于当前 actor 时公开投影返回不可下载原因。

### 5.3 实际自举文件

`download?file=generated&delivery_id=…` 返回 `.tar.gz` 部署包，包含 `data.key`、`control.key`、对应公开证书／链与 CA、`configure.sh` 及公开配置说明；不包含 CA 私钥或应用 Bearer。第三步优先展示此包及到期／不可用状态。

手动上传的兼容流程保留 `download?file=csr`：在 Client 本机生成独立 P-256 密钥与 CSR，拒绝覆盖已有私钥。脚本按普通下载文件运行，例如 `sh ./192.168.2.2-generate-csr.sh`，0644 即可，无需 `sudo` 或 `chmod`；提示仅在高级上传模式展示。原 `installer` 与公开 `bundle` 继续可用，要求两套证书及 Admin 控制回连配置；公开 bundle 包含 `public_files`、`generate_csr_sh`、`configure_sh`、`config_template`，不包含私钥或 Token。

两种交付路径的配置脚本均要求显式设置 `CLIENT_INTERNAL_PORT`、`CLIENT_OUTBOUND_PORT`、`TOKEN_FILE`、`MATERIAL_DIR`，通过 `sh ./configure.sh` 运行，检查材料文件存在、端口有效及私钥／Token 无组和其他用户权限，以 0600 和不覆盖方式写出 `communication-node.json`。模板中的 0 端口是待填写占位，不能直接当完成安装的配置运行。脚本不会自动建立系统服务、生成或复制业务凭据，也不会自动启用远端通信。

当前生成配置将既有应用 Token 文件映射至部署指定的服务凭据引用。原应用各方向凭据必须由部署人员对齐；页面不提供凭据输入或热轮换。独立控制登记从当前有效公开控制证书动态读取，新 Client 不要求重启控制进程才能识别其证书。

## 6. 节点运行与连续性

正式监听恢复本地已确认的配置选择后，仍需控制准入及正式探针才接收新业务；没有首个受管配置时返回拒绝。命令限于 `inspect / check / prepare / activate / discard-prepared / reconcile`，关联节点、环境、方向、revision、digest、epoch 和基线。报告验证节点身份和单调序号。

控制面中断时，持续运行且已获准入的节点保留本进程最后确认的版本。节点重启、版本变更或明确撤销准入后关闭新业务，不能仅凭磁盘记录放行。控制失联超过页面观察阈值只代表状态陈旧，不是停机或未执行证明。新节点不能直接加入未决发布或依据尚未实现的期望版本纳流。

连接超时覆盖连接建立及 TLS 握手；`request_timeout_ms` 是请求上传结束后的响应空闲预算，每次响应数据刷新计时，持续流无该字段引入的总时长限制。超时销毁当前连接，不自动重发业务。普通切换保留已转发请求；案卷 outbox、原命令幂等键、回执及结果未知机制不变。

当前每节点每版本单一登记指纹，换证需维护窗口，准入切换期间可能返回 503。自动双指纹重叠、服务 Bearer 热轮换和页面一键紧急吊销均未交付。紧急处置仍通过独立部署通道停止节点、撤销访问、处理既有连接并核实原业务结果。

## 7. 当前后端 API 与页面契约

前缀 `/api/service-connections`，成功直接返回 DTO；错误沿用现有 error/message 边界。所有写入带 `Idempotency-Key`。Business 管理端白名单转发至 Service Admin，Service Admin 前端保留自身客户端适配，不能误投到另一套资源控制 API。

| 方法与相对路径 | 输入／用途 |
|---|---|
| `GET /clients` | `q`、`status`、`page`、`page_size`；返回 Client 分页列表 |
| `GET /clients/:id` | 单 Client 配置、诊断、证书、双方向状态和执行记录 |
| `POST /clients` | IP、端口、TLS 名称、数字超时及说明；创建 Client |
| `POST /clients/:id` | 上述配置及 `control_version`；CAS 更新 |
| `POST /clients/:id/diagnostics` | 固定目标分层诊断 |
| `POST /clients/:id/certificates` | `purpose: data/control`、`action: issue/import`、公开 `pem` |
| `POST /clients/:id/certificates/generate` | 空对象 `{}` 与原幂等键；生成或复用独立数据／控制身份，返回公开 Client 与交付元数据，不返回私钥 JSON |
| `POST /clients/:id/tests` | 组合全部已登记 Client，编排双方向实际节点测试 |
| `POST /clients/:id/activations` | 按双方向测试关联及底层 CAS／排他条件启用 |
| `POST /clients/:id/reconcile` | 核实原操作结果，不新发业务发布 |
| `POST /clients/:id/resume` | 重验条件后继续原操作 |
| `GET /clients/requests/lookup?kind=…` | 原幂等键从请求头传递；按当前 actor 找回原请求 |
| `GET /clients/:id/download?file=csr/installer/bundle` | 下载 CSR 脚本、配置脚本或公开接入包 |
| `GET /clients/:id/download?file=generated&delivery_id=…` | 管理鉴权及生成 actor 限制的 tar 下载；有效期内可重新下载 |
| `GET /certificates/:id/download?file=certificate/chain/ca` | 下载已完成证书资产的公开材料 |
| `GET /capabilities` | 当前诊断、签发、导入及 `certificate_generation` 能力；当前 Client 另返回生成策略与原因 |

底层 `/catalog`、连接／revision、test、activation、operation 的 reconcile／resume、restoration、audit 与原请求查询接口仍服务原版本协议；当前页面通过 Client facade 编排，用户无须分别创建环境／方向。独立控制监听仍提供 `GET /internal/v1/service-connection-agent/commands` 与 `POST /internal/v1/service-connection-agent/reports`，只向登记节点开放，不是浏览器管理接口。

完整四步接入使用宽版 `GuardedDialog`，不再在列表底部展开。共享 `OnboardingSteps` 展示“服务配置 → 证书准备 → 安装联机 → 测试与启用”。数字不可点击；新建通过“保存并下一步”保存并进入证书弹窗，后续仅用“下一步”依序推进，可用“上一步”返回。父接入弹窗与编辑／证书子弹窗互斥，关闭子弹窗返回原步骤；列表“接入配置”定位首个未完成步骤。

证书弹窗默认 `generate` 模式，不渲染文件控件；显式点击生成按钮才发送 `{}`，成功后下载部署包。仅选择 `upload` 模式才显示用途、文件类型和文件选择，选文件不发送，点击上传按钮才读取、校验及提交公开 PEM。生成／下载、上传与原请求结果未知继续使用忙碌关闭保护。浏览器待确认记录仅保存请求键与公开参数，不保存生成的私钥或包内容。

完成条件依次为配置已保存、当前两份独立证书有效、当前版本的 `installation.ready`、两个方向均 `converged`；每项依赖前项完成。未完成当前项不得前进，前置条件失效时清除下游完成展示并返回首个未完成步骤。完成项数字下显示绿色勾，已完成路径显示绿色流向动画，并尊重减少动态效果偏好。下载不推进完成状态，控制心跳不替代第四步的数据监听及应用认证验证；原请求未知、核实、续行及忙碌关闭保护保持原语义。

列表、详情、能力和操作请求错误通过 `useCommunicationNotices` 交给现有 Sonner `AdminToaster` 在右下角展示“操作失败＋原因”。按作用域记录最近错误并去重，成功恢复后清除；轮询不重复弹出同一失败。列表失败保留加载失败／重试状态，不能显示“尚未添加 Client”。本地字段校验仍在字段旁，诊断与持久操作状态仍在详情。通知展示不改变 API 错误语义，也不替代接口根因排查。

## 8. 验证与证据

2026-11-24 本轮后台生成与弹窗接入改动的验证结果，不累计此前测试数字：

| 验证 | 已观察范围 |
|---|---|
| 后端 | 通信 8 项测试及 TypeScript 检查通过 |
| 前端 | Business 22 项、Service 2 项，共 24 项测试通过，两端构建通过 |
| Node 真实隔离全栈 1/1 | 后台生成 → 下载 → 独立密钥及 0600 权限 → 实际运行 `configure.sh` → 当前指纹心跳 → 双方向激活；断控制超过 31 秒后持续运行节点转发 200，重启后 503；临时材料已清理 |

全栈入口为 [full-stack.test.mjs](../xyuno-backend/services/communication-node/full-stack.test.mjs)，生成／交付专项入口为 [client-certificate-generation.test.ts](../xyuno-backend/services/service-admin-server/tests/client-certificate-generation.test.ts)、[certificate-delivery.test.ts](../xyuno-backend/services/service-admin-server/tests/certificate-delivery.test.ts)。运行前提和命令见[节点手册](../xyuno-backend/services/communication-node/README.md)。本轮文档维护依据实现与已完成验证记录，不以文档更新冒充重新运行测试。

本轮自动验证未对用户实际 Client 执行生成、签发或启用，隔离验证不能替代实际接入验收。双方向实际状态与原操作核实入口保持在步骤之外，控制联机失效回退第三步后仍可查看原状态、核实或继续原操作。

真实 5175 浏览器已只读确认宽版接入弹窗及第三步未联机时禁止下一步。用户已有 Client 的证书与部署包信息可见；该次检查仅打开配置，没有触发生成、上传、下载或激活，不据此推断实际双方向通信已通过。

本地已执行 `007-service-connection-assets.sql` 迁移，保留原环境配置更新 18086 管理后端。实测 `/readyz` 为 HTTP 200，响应 `{"status":"ok","service":"service-admin-server"}`；5175 代理的 `/api/service-connections/clients` 在无凭据时返回 401，确认请求已进入管理鉴权边界。此前“找不到指定记录。”的根因是旧运行进程未加载 `clientFacade`，路由将 `clients` 误作旧连接 ID。新运行进程已加载 Client facade，修复该路由误判；此修复与通知展示调整分别成立。

本地 `008-service-connection-agent-identity.sql` 已应用；本轮配置受保护 `certificateDelivery` 目录并重启 API 18086 与独立控制 18446，ready 返回 200，本地服务更新完成当时交付目录为 0 项。18446 拒绝无 Client 证书的 mTLS 连接；本地控制地址 `127.0.0.1` 仅用于开发，远程接入须配置 Client 实际可达的 Admin 控制地址。未填充假 Client；交付目录 0700、私钥文件 0600。后台生成、双 CA 签发／导入与下载能力已接入。

当前 Admin communication-node 因尚未配置实际受保护的应用 Bearer 和目标而未启动，未以开发假 Token 替代。测试／启用仍需实际 Client 安装、材料与既有应用凭据对齐及实际双方向检查。管理后端就绪、代理鉴权响应、用户登录查看页面均不能替代这些运行条件。本轮属于本地更新，未执行生产部署或生产流量切换。

核心实现入口：

- [Client 页面](../packages/admin-ui/src/communication/clients.tsx)、[配置表单](../packages/admin-ui/src/communication/client-editor.tsx)、[证书表单](../packages/admin-ui/src/communication/client-certificate.tsx)、[请求通知](../packages/admin-ui/src/communication/request-notices.ts)。
- [Client 编排](../xyuno-backend/services/service-admin-server/src/business/connection-clients.ts)、[接入业务](../xyuno-backend/services/service-admin-server/src/business/connection-onboarding.ts)、[接入端口](../xyuno-backend/services/service-admin-server/src/ports/connection-onboarding.ts)、[接入适配器](../xyuno-backend/services/service-admin-server/src/infrastructure/communication-onboarding.ts)。
- [私钥短期交付端口](../xyuno-backend/services/service-admin-server/src/ports/certificate-delivery.ts)、[受保护交付存储](../xyuno-backend/services/service-admin-server/src/infrastructure/certificate-delivery.ts)。
- [API 路由](../xyuno-backend/services/service-admin-server/src/api/app.ts)、[控制运行时](../xyuno-backend/services/service-admin-server/src/runtime/connection-control.ts)、[版本与动态身份](../xyuno-backend/services/service-admin-server/src/business/service-connections.ts)。

隔离全栈通过不能证明当前任意远端已安装、应用凭据已对齐或生产链路已连通；这些事实必须由对应环境的部署与实际节点结果确认。原业务范围及交付限制见[业务规格](SERVICE_COMMUNICATION_CONFIGURATION_SPEC.md)。
