# Model 调用方获取 Prompt：接入指南

更新：2026-11-27。当前方向是**第三方调用我们的 API，获取 Prompt JSON 或文件**。我们托管接口与 Prompt 管理数据，第三方不需要部署接收端。调用只读，不会发布草稿、填充变量或使 Prompt 自动进入模型运行时。本文路径沿用历史文件名；原主动发送协议已停用，见末节。

## 1. 开通调用方

平台超级管理员在“服务间通信 → Model”创建调用方，填写名称并勾选允许读取的 Prompt。授权范围只包含平台所属、未归档且至少有一个已发布版本的方案；不授予租户方案、管理草稿或管理 API 权限。授权按 Prompt ID 生效，可读取该方案的已发布版本，包括后续新发布的版本；调用时仍须明确指定版本号。

创建成功时返回一次独立 Bearer 凭据，前缀为 `mpc_`。第三方须安全保存；管理端只存 SHA-256 哈希，列表、详情、操作核实与相同请求重放不会再次返回原凭据。若创建响应丢失，先核实原操作，再显式轮换凭据获取新值，不反复创建调用方。轮换后旧凭据立即失效；停用调用方或移除授权也会阻止后续读取。

该凭据与管理端登录凭据、用户 SK、旧出站目的地凭据分开。第三方不需要管理员账号。没有授权的 Prompt 与不存在／不可用的版本均返回 404，不能通过该接口枚举其他方案。

## 2. 对外读取 API

设 `BASE_URL` 为部署方提供的业务管理后端地址。两个接口由现有 `business-admin-server` 承载，不是另起一个第三方接收服务。

| 方法与路径 | 响应 |
| --- | --- |
| `GET /integrations/v1/prompts/:id/versions/:version?format=markdown` | JSON：已发布定义、配套配置、渲染后的模板文本与元数据 |
| `GET /integrations/v1/prompts/:id/versions/:version/file?format=markdown` | UTF-8 模板文件附件 |

每次请求携带 `Authorization: Bearer <调用方凭据>`。`version` 必须是明确的已发布正整数版本号，不支持 `latest` 或草稿。`format` 可取 `markdown/xml`，省略时为 `markdown`；重复参数、其他查询参数均被拒绝。仅支持 GET，不接收上传或填写变量的请求体。

两种成功响应均设置 `Cache-Control: private, no-store` 和 `X-Content-Type-Options: nosniff`。

### JSON 数据

成功为 HTTP 200，`Content-Type: application/json; charset=utf-8`，直接返回以下对象结构，不包装管理端的 `code/data` 信封：

| 字段 | 含义 |
| --- | --- |
| `prompt_id / prompt_name / version` | 方案 ID、发布时名称与指定版本号 |
| `published_at / renderer_version` | 发布时间与渲染器版本 |
| `checksum` | 已发布版本快照的校验值，**不是下载文件的校验值** |
| `definition` | 完整已发布 PromptContent，包含 `sections/variables/configText` 等定义 |
| `configuration` | 将该版本 `configText` 解析后得到的 JSON 对象 |
| `file.format / file.mode` | `markdown` 或 `xml`；模式固定为 `template` |
| `file.filename / file.content_type` | 文件名与 MIME |
| `file.checksum` | `file.content` 的原始 UTF-8 字节 SHA-256，小写十六进制 |
| `file.content` | 按该版本的段落顺序、启停及统一渲染规则生成的模板文本 |

不返回管理草稿、租户／操作人信息或调用方凭据。JSON 可供第三方读取模板定义、变量定义和配套配置；配置字段是否能用于其模型，仍由第三方按自身协议解释。

### 文件下载

文件正文与相同参数 JSON 响应的 `file.content` 一致，模板变量保持未填值。Markdown MIME 为 `text/markdown; charset=utf-8`，XML 为 `application/xml; charset=utf-8`。文件名为 `prompt-<id>-v<version>-template.md` 或 `.xml`。

响应包含 `Content-Disposition: attachment`、UTF-8 字节数 `Content-Length` 和 `X-Prompt-SHA256`。第三方应对收到的原始文件字节计算 SHA-256，与该响应头或 JSON 的 `file.checksum` 比较；核对前不要转换换行、去空白或重新格式化。下载不产生“发送成功”或“模型已生效”记录。

## 3. 调用示例

以下域名、ID 均为占位内容；`MODEL_PROMPT_TOKEN` 由第三方从自己的受保护凭据配置注入，不要把实际凭据写入文档或提交到仓库。

```sh
MODEL_PROMPT_BASE_URL='https://admin.example.com'
MODEL_PROMPT_ID='替换为已授权的Prompt编号'
MODEL_PROMPT_VERSION='1'

# 读取 JSON 定义、配套配置和 Markdown 模板。
curl --fail-with-body --silent --show-error \
  --header "Authorization: Bearer ${MODEL_PROMPT_TOKEN}" \
  "${MODEL_PROMPT_BASE_URL}/integrations/v1/prompts/${MODEL_PROMPT_ID}/versions/${MODEL_PROMPT_VERSION}?format=markdown"

# 下载 XML 模板，并保存响应头供校验。
curl --fail-with-body --silent --show-error \
  --header "Authorization: Bearer ${MODEL_PROMPT_TOKEN}" \
  --dump-header prompt-headers.txt \
  --output prompt.xml \
  "${MODEL_PROMPT_BASE_URL}/integrations/v1/prompts/${MODEL_PROMPT_ID}/versions/${MODEL_PROMPT_VERSION}/file?format=xml"

shasum -a 256 prompt.xml
```

读取接口不需要 `operation_id` 或 `Idempotency-Key`；GET 不修改配置。网络异常后可重新读取同一版本，仍需检查 HTTP 状态和文件校验值。

## 4. 错误与限制

| HTTP 状态 | 常见原因 |
| --- | --- |
| 400 | format 无效、重复／不支持的查询参数，或 Prompt ID 编码错误 |
| 401 | 缺少／错误的调用方 Bearer、凭据已轮换或调用方已停用 |
| 404 | 未授权的 Prompt、不存在的版本、已归档方案、租户方案或不存在的路径；不返回私有内容 |
| 405 | 使用 POST 等非 GET 方法 |
| 5xx | 服务端暂时无法完成读取；不能将错误正文当作 Prompt 文件 |

该 API 不提供列表、自动选择最新版、草稿、填值导出、上传、发布或生效回执。`mode/values` 等额外查询参数不会被静默忽略。停用、撤销授权及归档在请求时重新检查，不能将此前拿到的凭据等同于永久授权。

错误响应沿用业务 HTTP 结构，例如凭据错误为 HTTP 401：

```json
{"code":"invalid_caller_credential","data":null,"message":"Model 调用方凭据无效或已停用。"}
```

常见错误码为 `invalid_caller_credential`、`prompt_not_found`、`invalid_query`、`invalid_format`；客户端应同时检查 HTTP 状态和错误码，不依赖中文 message 判断分支。

## 5. 管理 API 与配置持久化

以下管理路径均位于 `/admin/v1/product/prompts/model-callers` 下，仅允许已认证的 `superadmin`，不能使用第三方 Bearer 调用：

| 方法与相对路径 | 用途 |
| --- | --- |
| `GET /` | `{items, legacy_items}`；新调用方与旧出站配置分别列出 |
| `GET /prompts` | 可授权方案 `{items:[{id,name,versions}]}` |
| `POST /` | 创建：`operation_id/name/prompt_ids`，可选 `enabled` |
| `GET /:id` | 调用方详情，不含明文凭据 |
| `POST /:id` | 更新：`operation_id/revision/name/prompt_ids/enabled` |
| `POST /:id/rotate` | 轮换：`operation_id/revision`；首次成功响应含新 `token` |
| `GET /requests/:operation_id` | 当前管理员的原操作结果快照，不含 token |

创建首次成功响应也含 `token`。公开调用方字段为 `id/name/prompt_ids/enabled/revision/has_credential/updated_at`；`prompt_ids` 最多 200 项，可为空，空范围不能读取任何 Prompt。默认启用，配置更新使用 revision 防止并发覆盖。

管理写操作的 `operation_id` 为 8–100 位字母、数字、下划线或短横线。同一管理员的操作编号与请求内容绑定，成功后的同请求重放返回原公开结果；不同请求复用编号返回 409。前述规则用于配置写入，不改变第三方 GET 的只读语义。

实现位于 `xyuno-backend/services/xinyuzhou-api/src/`：`api/prompt-integration.ts`（对外 HTTP）、`business/prompts/callers.ts`（授权与版本读取）、`business/ports/model-callers.ts` 和 `data/model-callers.ts`（调用方持久化），由 `runtime/business-admin.ts` 装配。

## 6. 运行配置与验证范围

本轮不新增独立接收服务或环境变量。沿用现有业务管理后端与业务 PostgreSQL 配置，Prompt schema 惰性初始化增加 `model_callers`、`model_caller_operations` 表；数据库保存调用方哈希和配置操作结果，不保存明文 token。

当前开发环境业务后端为 `http://127.0.0.1:18187`，业务前端为 `http://127.0.0.1:5175`。Vite 将 `/integrations/v1` 代理到 `BUSINESS_ADMIN_API_TARGET`，便于本地联调。生产接入须由部署方提供真实 API 域名，并将 `/integrations/v1` 路径转发到业务管理后端；Vite 代理不是生产托管方案。其他机器的第三方调用不能使用指向自己机器的 `127.0.0.1`。

后端在 `xyuno-backend/services/xinyuzhou-api` 下执行：

```sh
XINYUZHOU_TEST_PG_BIN=/opt/homebrew/opt/postgresql@18/bin bun test \
  tests/model-callers.test.ts tests/prompt-delivery.test.ts \
  tests/prompts.test.ts tests/prompt-renderer.test.ts
npm run check
npm run build
```

本轮实现方报告定向测试 21/21 通过，类型检查及构建通过；随后补验“授权方案归档后仍能停用调用方”通过。调用方专项使用真实 business runtime HTTP 与独立临时 PostgreSQL，覆盖 JSON 定义／配置、Markdown/XML 文件一致性、认证、授权范围、未发布版本拒绝、停用、轮换、重启持久化及旧数据隔离。

当前运行环境也已检查：直连 18187 和经 5175 代理访问 `/integrations/v1` 下的读取接口，无凭据均返回 401 `invalid_caller_credential`，证明两个入口已读取本轮接口实现。该运行检查只验证路由和认证生效；带凭据的完整数据读取证据来自上述隔离 HTTP 测试。这些是本地验证，不代表第三方网络、生产反向代理或模型运行时已联通；真实第三方部署环境与模型加载尚未验收。

## 7. 历史出站功能

此前实现的 Model 目的地 `json_url/file_url` 与“管理端主动 POST JSON/multipart”不再是当前接入方式。旧目的地与发送记录保留只读，旧配置写入／发送请求返回 409；旧目的地不会自动转换成新调用方授权或凭据。

历史发送记录中的 `received` 只说明当时接收确认，不能解释为模型已生效；`unknown` 仍不能被标记为成功或自动重发。第三方按本文 GET 读取 Prompt，与历史出站 `operation_id/checksum` 回执是两套不同流程。
