# 阿里云安全审计只读同步验收

2026-12-01。实现位置为 `/Users/markqin/xb-project/xyuno-remake`。本次完成 Business 管理端读取阿里云既有检测结果、增量落库与展示，尚未完成真实云账号联调。同步默认关闭；当前本地 `credential_configured=false`、`enabled=false`、记录数为 0，用户将自行配置凭据后再通知验证。不能据此认定全链路送审或拦截已上线。

## 调整

- Business 使用 Green `2022-09-26` 的 `GetScanResult`，查询 `ResourceType=multiModal`；不提交检测、不修改云规则、不自动开通收费服务。页面接入真实 API，空数据展示空态。
- 后台同步循环每秒检查，分页大小 100、目标时间窗口 1 小时；达到 50,000 条边界时拆窗，持久化子窗目标并保持水位单调。回看重叠和查询延迟各为 120 秒，租约 90 秒，失败后等待 1 分钟；异常缺失末页不推进水位。
- 时间按 UTC+08:00 解释是当前接入假设；官方查询文档未明确时区与时间边界包含性，须在真实账号联调时核对。重叠窗口配合幂等落库处理重复结果，不保证补齐无限延迟或云端已过期数据。
- 保存原始记录、`ScanResult` 与阿里云建议。风险、建议阻断与业务实际执行的拦截分别表达；原文缺失保持缺失，不用空字符串或其他内容伪装恢复。
- external 新请求分别保留响应头 `x-request-id` 与响应体 `id`，按实际千问绑定采购账户匹配 `BailianRequestId`，不混用两个标识。多候选不强行关联；旧 lingxin 协议未提供百炼 ID，历史记录不能据此回溯。C++ 与 Python 资源适配器未改动。
- 未关联记录仅超管可见；普通租户仅可见可靠归属本租户的记录，不按文案、时间邻近等猜测归属。

## 本地运行

迁移包含 Client core `0009-provider-audit-identifiers.sql`、Business `0017-security-audit.sql` 与 `0018-security-audit-window-target.sql`。后者补充持久窗口目标；运行前需确认当前所连数据库已应用三项迁移，不把 Client 与 Business 数据库混用。

阿里云凭据只供 Business 服务读取，支持下列环境变量或对应私有文本文件路径：

| 值 | 文件路径变量 |
| --- | --- |
| `ALIBABA_CLOUD_ACCESS_KEY_ID` | `ALIBABA_CLOUD_ACCESS_KEY_ID_FILE` |
| `ALIBABA_CLOUD_ACCESS_KEY_SECRET` | `ALIBABA_CLOUD_ACCESS_KEY_SECRET_FILE` |
| `ALIBABA_CLOUD_SECURITY_TOKEN`（STS 时使用） | `ALIBABA_CLOUD_SECURITY_TOKEN_FILE` |

`scripts/run-business-admin.sh` 的 `env -i` 启动边界现仅向 Business 透传上述六项，不传给浏览器或 Client。用户在启动终端配置并 export 后，停止原启动器并在根目录重新执行 `bash scripts/run-business-admin.sh dev`，使 Business 读取新环境；仅刷新页面不会加载凭据。不要将凭据写入仓库或前端配置。

超管进入 `/audit-settings` 查看凭据状态，确认查询地域、起始时间与同步配置后启用。当前保持关闭；后续应以实际云端记录核对请求 ID、时间、分页、水位及归属，再确认同步运行。查询权限为 `yundun-greenweb:GetScanResult`；当前调用身份可读主账号范围的数据，租户过滤由本地权限边界执行。

## 实际执行

- 后端 `check`、`build` 通过；安全审计 PostgreSQL 测试 4 项、相邻 ingest-settings 测试 1 项通过；external 供应商隔离集成测试 1 项通过、0 skip（`inspect_v1`）。末页缺失水位问题已修复并纳入补测。
- 本地当前源码已重启，页面 5175、Client 18185、Business 18187、内部端口 18189/18190；Business 使用隔离库 `xyuno_business_admin_local`，Client 使用既有历史本地库。四个只读管理 API 返回 200。未使用真实阿里云凭据发起云查询。
- 前端 8 项 DOM 测试与 `build` 通过。主 Agent 在本机 Chrome 的 5175 页面检查深色桌面审计总览、接入设置与对话空态；设置弹窗未修改直接关闭、修改后提示、继续编辑保留间隔值 6、改回原值 5 后直接关闭，重新打开保持初始关闭状态。此记录不将空态验收视为有数据验收，也不宣称所有关闭路径及云端查询均已验证。
- 页面时间固定展示为 `YYYY-MM-DD HH:mm:ss`，注明北京时间，不展示微秒或 AM/PM。未修改起始时间时保留原 PostgreSQL 微秒精度值；后端同步保留该精度，避免仅修改间隔却误判起始时间变化、重置水位。对应 PostgreSQL 断言通过，安全审计测试总数仍为 4 项。

官方依据：[检测结果查询及导出 API](https://help.aliyun.com/zh/document_detail/3065341.html)。未传查询时间默认最近 7 天，不等同于已确认的历史保留期限；无风险原文能否返回仍以实际云端响应为准。
