# Model 服务 Prompt 接收协议

更新：2026-11-27。本文按本轮发送端实现定义接收协议，供 Model 服务实现接口。管理后端主动 POST；浏览器不直接连接 Model 服务。接收端尚需实现并联调，本文不代表任何实际 Model 服务已连通，也不代表 Prompt 已进入模型运行时。旧 Prompt 设计与验收记录中的“尚无发送链路”描述的是此前阶段。

## 1. 接口与认证

在“服务间通信”的 Model 服务配置中保存两个完整地址：`json_url` 接收 JSON，`file_url` 接收文件。路径由接收端自行确定，例如 `https://model.example.com/api/prompts/json` 和 `https://model.example.com/api/prompts/file`；这些是示例，不是已存在的接口。两个地址均使用 POST。

地址支持 HTTP/HTTPS（包括内网地址），不得带 URL 用户名、密码、查询参数或片段。发送端不跟随重定向。当前 Model 链路使用配置的 Bearer 凭据，不能据此声称已复用 Client 通信节点的 mTLS 接入流程。超时默认 30 秒，可配置 1–120 秒。

每次请求携带：

```http
Authorization: Bearer <接收端专用凭据>
Idempotency-Key: <operation_id>
```

接收端须校验自己的 Bearer 凭据，不能接受管理端登录凭据或用户 SK 代替。发送端加密存储目的地凭据，读取配置仅返回 `has_credential`，不回显密钥。

## 2. JSON 与文件请求

JSON 接口的 `Content-Type` 为 `application/json`，请求体如下。示例正文为三个字符 `abc`，校验值与其 UTF-8 字节一致，无末尾换行。

```json
{
  "operation_id": "prompt-send-demo-0001",
  "prompt_id": "prompt-demo",
  "prompt_name": "示例提示词",
  "version": 1,
  "format": "markdown",
  "mode": "template",
  "filename": "prompt-prompt-demo-v1-template.md",
  "content_type": "text/markdown; charset=utf-8",
  "checksum": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  "content": "abc"
}
```

文件接口使用 `multipart/form-data`，boundary 由 HTTP 客户端生成，包含两个字段：

| 字段 | 内容 |
| --- | --- |
| `metadata` | 上述信封移除 `content` 后的 JSON 字符串 |
| `file` | `content` 对应的 UTF-8 文件字节；文件名与 MIME 分别取 `filename`、`content_type` |

接收端应同时验证 header 与信封的 `operation_id` 一致，并以收到的正文 UTF-8 字节或文件原始字节计算 SHA-256，与小写十六进制 `checksum` 比较。校验前不要转换换行、去除空白或重新格式化 Markdown/XML。校验值仅覆盖文件正文，不覆盖整个 JSON 或 multipart 包。

文件由管理后端读取 Prompt 管理中指定的**平台方案已发布版本**，复用现有导出渲染器生成；不接受本机随意上传文件，也不发送未发布草稿。`version` 为版本号，`format` 为 `markdown` 或 `xml`；对应 MIME 为 `text/markdown; charset=utf-8` 或 `application/xml; charset=utf-8`，扩展名为 `.md` 或 `.xml`。

`mode` 为 `template`（保留模板变量）或 `filled`（按渲染规则填值，缺少必填值会阻止发送）。接收端若要执行模板，须自行实现相应变量处理；本协议不承诺自动接入模型调用。信封不包含完整变量定义、原始 `values` 或版本的配套配置 JSON；JSON 发送指的是上述固定信封，而不是任意模型配置下发。

## 3. 幂等与回执

接收端应持久保存 `operation_id` 与请求身份、checksum、处理结果的关联。同一操作重复到达且内容相同，返回已有回执，不重复处理；同一操作编号的内容冲突须拒绝。`operation_id` 由管理端生成，长 8–100 位，只含字母、数字、下划线或短横线。

接收端确认文件已可靠接收后，返回 HTTP 2xx 和以下 JSON，两个标识必须与请求完全一致：

```json
{
  "operation_id": "prompt-send-demo-0001",
  "checksum": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  "status": "received"
}
```

明确拒绝时，返回 HTTP 非 2xx 以及相同两个标识、`"status": "rejected"`。接收端不能在已受理但尚未确认结果时返回拒绝回执。回执须为不超过 16 KiB 的 JSON；建议响应头 `Content-Type: application/json`。

发送端状态解释：

| 状态 | 含义 |
| --- | --- |
| `pending` | 外发前已持久保存发送意图，尚无最终回执 |
| `received` | HTTP 2xx，且回执中的操作编号、checksum 匹配，status 为 received；只证明接收，不证明加载或生效 |
| `failed` | HTTP 非 2xx，且匹配的回执明确为 rejected |
| `unknown` | 超时、连接中断、重定向、空／非法／过大回执、标识不匹配或其他未满足以上条件的响应 |

仅返回 HTTP 200、`{"success":true}`、`status: applied` 或普通 HTTP 500 均不能确认发送结果，会记为 `unknown`。发送端不展示远端原始回执正文或头。

同一操作编号和相同请求再次提交，只返回持久记录，不再次外发；更改请求后复用该编号会返回 409。重启等情况下残留的 `pending` 在超过“配置超时＋5 秒”后读取时转为 `unknown`。未知结果不能通过自动换编号重发解决，应由操作人员让接收端按原 `operation_id` 与 checksum 核对。当前没有远端状态查询、自动重试或手动标记成功接口，本地查询不能替代远端核实。

## 4. 管理端调用与记录

以下路径均位于 `/admin/v1/product/prompts` 下，沿用业务管理认证；Model 配置和发送仅允许 `superadmin`，没有新增租户发送授权。

| 方法与相对路径 | 用途 |
| --- | --- |
| `GET /model-connections` | 目的地列表，响应 `{items}` |
| `POST /model-connections` | 创建目的地：`operation_id/name/json_url/file_url/bearer_token`，可选 `timeout_ms/enabled` |
| `GET /model-connections/:id` | 目的地详情 |
| `POST /model-connections/:id` | 更新：提交 `operation_id/revision/name/json_url/file_url/enabled`；省略 `bearer_token` 保留原凭据 |
| `GET /model-connections/requests/:operation_id` | 当前操作人的原配置保存结果快照 |
| `POST /:promptId/versions/:version/send` | 发送指定已发布版本 |
| `GET /deliveries/:operation_id` | 当前操作人的本地发送记录 |

发送请求示例：

```json
{
  "operation_id": "prompt-send-demo-0001",
  "destination_id": "已保存的目的地ID",
  "delivery": "file",
  "format": "markdown",
  "mode": "template"
}
```

`delivery` 可取 `json/file`；填值时可传 `values`。发送响应为记录对象，包含实际正文、SHA-256、版本、格式、模式、目的地 ID／名称／地址快照、发送方式和上述状态。历史记录不因后续修改模板或目标而重算，不保存 Bearer 凭据。`verified_at` 仅在有效 received 回执后赋值，不代表模型生效时间。

实现依据位于 `xyuno-backend/services/xinyuzhou-api/src/`：`business/prompts/delivery.ts`（授权、渲染、幂等与状态）、`business/ports/prompt-delivery.ts`（信封）、`infrastructure/prompts-delivery.ts`（HTTP 与回执校验）、`data/model-connections.ts`（持久化），由 `runtime/business-admin.ts` 装配。实际联通与运行时生效须另行验收。
