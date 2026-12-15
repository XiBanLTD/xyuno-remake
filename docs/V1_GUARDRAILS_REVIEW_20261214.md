# v1 进程盘点与阿里云 AI 安全护栏接入建议

2026-12-14 · base-1130 工作区 · 设计评审稿。未启用云服务、发送内容或改变拦截策略。v0 暂停，见[原计划](BUSINESS_ADMIN_REPLACEMENT_PLAN_20261207.md)。[12/13 的异步作品评估](AI_AUDIT_INTEGRATION_DESIGN_20261213.md)保留为发布场景的独立方案。

## 1. 本机状态

按 12/13 对比环境 start3.py 和固定发行 Compose 分开核查。端口无响应仅代表本次本机检查。未核验生产、云控制台、其他主机或已购服务。

| 组件 | 本地检查 | 职责 |
| --- | --- | --- |
| 业务管理前端 | 15177 无响应 | 安全看板、记录、用户关联、接入设置 |
| Platform | 18086 无响应 | 认证及资源管理，本地对比配置为只读切片 |
| Client | 18385、18389 无响应 | 用户业务、推理请求、内部业务关联 |
| Business | 18387、18390 无响应 | 管理接口、案卷接收、历史检测同步 |
| Client Worker | 固定发行定义了 worker，start3.py 未单独启动，运行未确认 | 异步生成等后台任务，需在完整模式验证 |
| Docker 发行环境 | 本机 Docker socket 不可用，22801、22802 无响应 | 未验证容器运行 |
| PostgreSQL | 127.0.0.1:5432 可用 | 只读检查 xyuno_cmp_biz3_1213，安全审计同步关闭、idle、无上次成功时间、记录 0 条 |

当前源码在 Business 进程内调度历史同步，单独启动 Client Worker 不会开启云检测。固定 compose.v1.yaml 未显式注入阿里云凭据，需核对实际部署的密钥挂载。未读取密钥。

## 2. 现有能力与缺口

下表后端路径相对于 xyuno-backend/services/xinyuzhou-api/src。

| 位置 | 已有行为 | 接入缺口 |
| --- | --- | --- |
| infrastructure/security-audit/aliyun.ts，runtime/business-admin.ts | AliyunScanReader 调用上海 Green GetScanResult，查询 multiModal 历史，支持环境变量或私有文件 | 未发现主动 MultiModalGuard 调用。连接检查、历史同步成功均不能证明实时防护 |
| api/security-audit/admin.ts，business/security-audit/service.ts | 配置、手动和定时拉取、看板、用户、记录、导出，保留供应商原始字段 | 需要实时检测状态和业务处置证据 |
| data/repositories/product-operations-admin.ts | 在千问采购账号范围内，用唯一供应商请求 ID 关联百炼记录 | 输入被阻断时模型请求可能根本不存在。独立送检必须先有本地操作 ID |
| runtime/application.ts，runtime/background-main.ts | 同一执行器装配供直接生成及后台任务使用 | 在执行器外包统一检测，检查重放、缓存、兜底和其他公开输出是否绕过 |
| business/inference/http-provider.ts，infrastructure/inference/provider-transport.ts | 外部 HTTP 通道为非流式，保存请求标识。qwen3.7-plus 单独路由到 Lingxin | 未发现主动注入百炼护栏头。无法据此排除云端业务空间已启用 |
| business/jobs/service.ts | answer 的 onEvent 可先追加事件并通知，随后保存最终结果 | 只检查最终结果可能太晚。须先识别可见文本和音频路径 |
| shared/security-audit-results.ts，data/security-audit/users.ts | 识别 query_security_check、response_security_check 及 pro | 补齐百炼 qwen_*、bl_* 和流式 hp 映射，并统一前端、用户统计和导出。未知服务单列 |
| 管理端 src/live/security-audit-dashboard.tsx | 图形展示，场景和维度通过下拉筛选。卡片发布记录可单独统计 | 卡片审核记录不证明云端检测。实际阻断、云建议和人工决定分开计数 |

测试结果：前端运行 npm test -- src/tests/security-audit*，11 个文件共 100 项，93 通过。security-audit-categories.test.tsx 的 7 项依赖旧按钮，当前图形为 div。需明确交互是否恢复，至少补测下拉联动、失败清空、键盘及卡片空态。后端运行 bun test tests/split/security-audit*.test.ts，原开发 socket 已失效，使用临时源码副本，仅适配测试库连接，4 个文件 23 项通过，14 个临时库均清理。以上不含真实云联调。

## 3. 选型

| 方式 | 推荐范围 | 限制 |
| --- | --- | --- |
| 独立 Green MultiModalGuard | v1 多供应商统一文本入口，首选 | 额外时延和费用，需要主动关联业务、明确失败策略 |
| 百炼原生护栏 | 经确认的北京地域、受支持的百炼直连模型，可用单个测试请求先验证 | 可传 X-DashScope-DataInspection 或开业务空间开关。空间开关影响该空间所有 Key，不能据模型名称推断上游 |
| 已有 GetScanResult | 历史对账、补录与统计 | 不承担出站放行。需实测主动请求能否在同地域、同账号的历史里查到 |

先按路由确定唯一主检测路径，避免重复计费。百炼原生功能地域限制与独立 Green API 可选地域要分别核实。现有读取器固定上海，不能假设北京记录自动可见。

### 12/14 服务码复核

[阿里云审核服务表](https://help.aliyun.com/zh/document_detail/3185007.html)已将百炼专用服务码列为即将下线、停止新增接入。[百炼原生护栏说明](https://help.aliyun.com/zh/model-studio/content-security/)仍列出历史映射。新接入优先验证独立 Green 路径，已有百炼记录继续参与历史统计。识别出历史服务码不代表当前账号能开通对应服务。

| 记录来源 | 输入 | 输出 |
| --- | --- | --- |
| 独立文本 | `query_security_check`、同名加 `_pro` 或 `_cb` | `response_security_check`、同名加 `_pro` 或 `_cb` |
| 流式文本 | 沿用实际输入检测码 | `response_security_check_hp` |
| 百炼历史文本 | `qwen_query_check`、`bl_query_guard` 及各自的 `_pro` | `qwen_response_check`、`bl_response_guard` 及各自的 `_pro` |

统计核对时分开判断模态、方向与检测结论。不能凭服务码中含有 query 或 response 就归为文本，不能用缺失方向或未知标签推断检测通过。重复识别同一记录时，保存原始服务码供对账。

## 4. 首期实现边界

1. 定义独立 GuardrailProvider、策略与决策记录。Client 和完整模式 Worker 使用同一装配，Business 负责配置、展示、对账。凭据经服务端受限身份单独注入，查询授权与主动检测权限分开。禁止向第三方模型路由透传护栏密钥。
2. 仅在隔离环境以合成文本开启。按租户、模型路由、场景和方向配置关闭、仅记录、强制三个模式。旧历史开关保持独立。先处理用户输入和可见回答，对系统提示、记忆、摘要、卡片、图片、音频建立显式覆盖清单，未经批准不发送。仅记录模式不能标记为受保护。
3. 生成前抽取最新用户文本，使用 query_security_check_pro。生成后在可见事件、接口返回和可重放结果发布之前检测完整回答，使用 response_security_check_pro。单次文本上限 2000 字符，超长不能截断后声称全量通过。首期对超长或未适配流式路径明确拒绝进入强制放行，后续分片须处理跨段上下文。流式评估 response_security_check_hp，使用每轮唯一 chatId、分片序号、结束 done，并先审后发。
4. 校验 HTTP、业务 Code、Data 与 Suggestion。强制模式下 pass 放行，block 停止并返回固定文案，mask 仅允许经验证的脱敏结果，watch 默认暂缓并进入复核。后两项是建议的本地策略。超时、限流、缺字段、未知建议独立记录为未确认，强制模式不透出原文。输出拦截保留模型用量与结算事实，不重跑模型。对实时复核须定义等待上限和用户提示。
5. 先记录本地操作 ID、租户、用户、会话、轮次、来源、方向、片段、内容摘要与策略版本。dataId 使用不含个人信息的关联 ID，不假定云端按此去重。保存检测 RequestId、模型 x-request-id、模型响应体 id 三种不同标识。原文按最小必要留存，密钥、身份信息不进日志。通过 Client 可靠事件向 Business 送达结果，按事件 ID 去重；仅用实测稳定标识与历史结果合并，歧义保留待关联，禁止跨租户猜配。
6. 显示应检数、已确认数、未检原因、实际拦截、仅命中、超时、重复率、P95 延迟和计费调用量。覆盖率以应检的唯一业务阶段数为分母，分片和历史拉取不能增加分子。保留策略版本、复核决定和回退记录。

## 5. C13 · AI 审核结果进入现有安全审计（P0，待实现）

所有来源节点的 AI 检测都进入 Business Admin v1 现有「安全审计」，覆盖检测记录、详情、看板、用户画像和导出。审核中心负责业务流程，审计记录保留每次检测的证据。普通聊天检测不自动创建人工审核工单。

| 场景 | 记录与展示要求 |
| --- | --- |
| 作品、角色卡、生成内容 | 按租户、账号、审核 ID、资源 ID、版本、轮次及快照摘要关联。审核详情能查本轮 AI 记录，审计详情能回查有权限的原单。旧版本迟到结果只归原轮次 |
| 对话输入与输出 | 按本地操作 ID、会话、消息、方向关联。输入被拦截时没有模型请求 ID 也要入审计 |
| 处置与异常 | 保存检测时间、供应商、服务码、策略版本、风险标签、建议、实际处置和耗时。人工结论另记。超时、限流、失败及未检测分别标识，不计通过，用户画像不把技术失败算违规 |

业务侧在记录结果的同一事务写入 Outbox，Business 按事件 ID 幂等消费，纳入现有 `business_archive.security_audit_records` 查询体系。跨节点重投只入一次。主动结果和历史同步以经核实的供应商账号、地域、服务码、检测请求 ID 对账，同一次检测只计一次。真正的复检保留独立明细。缺少可靠关联的记录进入待核实范围，允许迟到补关联，禁止按文本或时间猜配。节点 ID 仅用于追踪。

现有卡片过滤仅匹配 `card_publication_review`，看板的卡片风险值固定为空。需按审核对象和检测来源分别过滤，保留原发布审核数量，新增真实 AI 受检数、风险数和实际拦截数。仅有卡片上下文或人工记录时仍显示未检测。

## 6. 审核分流与风险统计

按 [C14–C15 分级分流与统计方案](V1_MODERATION_ROUTING_20261214.md) 执行评审。普通私聊由 AI 实时处理，watch 在私聊中采用安全回应或引导改写，普通私聊不进人工队列。公开与对外交付的成品保留人工终审。重大事件另走受限专审。检测覆盖、风险命中、实际动作、人工结论和曝光证据分别统计。

## 7. 验收顺序

- [ ] C13：使用同一作品两轮送审，模拟跨节点重复、历史补录和旧轮次迟到。每次真实检测仅计一次，当前轮次不被覆盖，记录、看板、画像和导出可对账，跨租户查询及跳转被拒绝。
- [ ] C13：验证输入拦截、检测超时和人工改判均可追溯。模拟 Business 暂时离线，恢复后补齐记录，无丢失、重复或错误归属。

- [ ] 统一服务码映射，明确图形交互需求，修复 7 项回归。在测试对比库跑通无云模拟，确认两条执行入口和历史补录。
- [ ] 覆盖输入阻断时模型零调用、输出阻断时用户零泄露、缓存及失败重试不重复生成、超长与部分分片失败、切换租户及角色权限。
- [ ] 获准后在独立测试账号和地域使用合成样本，测请求 ID、服务码、返回建议、历史可查性、两次入库只计一次、耗时及费用。先排查百炼空间自带护栏是否已开启。
- [ ] 按指定测试租户灰度，观察延迟、命中、误判和不可用率，再决定生产门槛。故障回退到上一个已验证策略或暂停受保护入口，避免静默放行。作品与多模态另行验收。

官方参考：[模型防护服务码](https://help.aliyun.com/zh/document_detail/3185007.html) · [MultiModalGuard 接口](https://help.aliyun.com/zh/document_detail/2937221.html) · [流式检测](https://help.aliyun.com/zh/document_detail/2980054.html) · [百炼原生护栏](https://help.aliyun.com/zh/model-studio/content-security/)
