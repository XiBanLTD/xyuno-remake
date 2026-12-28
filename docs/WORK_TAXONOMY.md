# 作品分类与推荐标签对接

业务管理后台在「内容管理」下提供「作品分类」(`/work-categories`) 和「推荐标签」(`/recommended-tags`)。词库在当前业务数据库内平台共享。`scope` 表示适用作品类型，分类固定为 `character`，标签可选 `character`、`story`、`all`。创建页和发现页分别设置展示开关与顺序，数字越小越靠前。

改名保留稳定 ID，并自动追加旧名称为别名。历史别名永久保留。停用、隐藏或收窄适用范围后，已有作品仍可保留原引用，新选择须符合当前配置。新增分类单选，历史多分类可保留或移除。数据模型与规则见 [词库服务](../xyuno-backend/services/xinyuzhou-api/src/business/taxonomy/service.ts) 和 [作品解析](../xyuno-backend/services/xinyuzhou-api/src/business/taxonomy/resolver.ts)。

## 接入范围与权限

| 接入点 | 当前能力 |
|---|---|
| v1 业务管理 | 管理读写接口与后台页面已接入 |
| v0 管理目标 | 经 `/business-targets/v0/product/taxonomy` 转发到旧目标适配服务，使用该目标身份及独立数据库 |
| remake Client API | 支持用户选项读取、作品稳定 ID 读写和发现筛选 |
| 原版 v0 用户 API、Vue 用户页 | 本次管理接入未覆盖，仍按原有实现运行 |
| remake React 用户页 | 当前仍为已暂停的本地演示工程，需要后续按本文接入真实 API |

管理 API 允许 `superadmin`、`admin`、`dealer` 读取，列表返回 `can_write`。仅 `superadmin` 可写。当前后台导航和维护页面仅对 `superadmin` 开放。管理写入要求 `Idempotency-Key`，编辑还要求当前 `revision`。并发冲突需重新读取，结果未知时使用原请求内容和原幂等键重试。

用户选项接口使用现有用户登录会话或用户凭据，执行身份认证和产品读取权限检查。Client 服务通过已配置的 Client → Business 通信节点访问词库，需要分别授权以下接口。

| 通信授权 | 内部接口 | 用途 |
|---|---|---|
| `c2b.taxonomy.read` | `GET /internal/v1/taxonomy` | 当前可选项 |
| `c2b.taxonomy.snapshot` | `GET /internal/v1/taxonomy/snapshot` | 服务端解析稳定 ID、旧名称和停用引用 |

完整接入需要两项授权。内部快照包含历史别名和停用词条，仅供服务端解析。用户选项响应过滤停用项及当前页面隐藏项，并移除 `aliases`。通信未配置、未授权或不可达时，选项接口返回 `taxonomy_unavailable`。通信配置要求 HTTPS，回环地址允许 HTTP。凭据留在服务端。路由与授权定义见 [词库 API](../xyuno-backend/services/xinyuzhou-api/src/api/taxonomy.ts) 和 [通信 API 目录](../xyuno-backend/packages/xinyuzhou-service-rules/src/service-apis.ts)。

## 用户端读取选项

```http
GET /api/v1/taxonomy?scope=character&surface=create&kind=category
GET /api/v1/taxonomy?scope=character&surface=create&kind=tag
GET /api/v1/taxonomy?scope=story&surface=discover&kind=tag
```

`scope` 必填，取 `character` 或 `story`。`surface` 必填，取 `create` 或 `discover`。`kind` 可省略，省略时返回两类词条。重复参数、未知参数、`scope=all`、`include_disabled` 均返回参数错误。故事分类查询返回空列表。

Client API 直接返回 `{ items, total }`。以下展示分类初始数据中的一项，时间字段作示例。

```json
{
  "items": [
    {
      "id": "category-modern",
      "kind": "category",
      "name": "近代现代",
      "scope": "character",
      "enabled": true,
      "create_visible": true,
      "discover_visible": true,
      "create_order": 0,
      "discover_order": 0,
      "revision": 1,
      "created_at": "2026-11-30T00:00:00.000Z",
      "updated_at": "2026-11-30T00:00:00.000Z"
    }
  ],
  "total": 1
}
```

前端使用 `id` 作为选中值，`name` 作为显示文本，按响应顺序展示。初始词库有 4 个角色分类、8 个创作推荐标签和 17 个发现推荐标签。已选作品内容独立读取，编辑时需展示并保留作品中的停用或隐藏选项。

## 保存作品与自定义标签

沿用 `/api/v1/works` 创建和作品更新接口，将引用放入 `content`。以下为角色作品的内容示例，选择「近代现代」「慢热」，同时填写自定义标签「雪夜」。

```json
{
  "category_ids": ["category-modern"],
  "tags": ["慢热", "雪夜"],
  "tag_ids": ["tag-slow"]
}
```

`category_ids` 指定分类。`tags` 保存完整的标签显示文本，包含官方选择及自定义输入，`tag_ids` 只列官方引用。若同时提供名称和 ID，每个 ID 都须有对应名称或别名，否则返回 `taxonomy_reference_conflict`。服务端补齐可读的 `categories`、`tags`，并保存稳定引用。

仅选择官方标签时可只传 `tag_ids`。纯自定义标签应传 `tags` 和 `tag_ids: []`，这样即使文本恰好等于某个词条，也按作者自定义文本保存。旧客户端只传名称数组时，服务端兼容解析当前名称与历史别名。

例如官方「慢热」改名为「慢慢来」后，携带 `tag-slow` 的作品读取为新名称。显式保存为 `tag_ids: []` 的自定义「慢热」继续显示作者原文。作品标签上限仍为 20 项，每项最多 50 字符。类别名称上限 30 字符。用户端若采用原版创作页的 6 项限制，可在展示层继续执行。

## 发现页查询

```http
GET /api/v1/catalog/works?kind=character&world=category-modern&tags=tag-slow&tags=雪夜
```

分类参数 `world` 或 `category`、标签参数 `tag` 或重复的 `tags` 接受稳定 ID，也兼容当前名称、旧名称及自定义标签。以上请求要求同时命中该分类和两个标签，分页在匹配后执行。用户端推荐入口读取 `surface=discover`。热门标签继续读取 `/api/v1/catalog/tags`，按当前用户可见公开作品统计，合并同一词条的新旧名称，取前 7 项。性向、偏好和玩法仍使用现有发现筛选参数。

## 测试入口

在 `xyuno-backend/services/xinyuzhou-api` 中执行领域测试。

```sh
npm run build
node --test dist/tests/migration/taxonomy.test.mjs dist/tests/migration/taxonomy-resolver.test.mjs
```

数据库事务测试为 `tests/migration/taxonomy.integration.mjs`，构建后用 `node --test dist/tests/migration/taxonomy.integration.mjs` 执行，要求 `XINYUZHOU_TEST_PG_BIN` 指向本机 PostgreSQL bin 目录，测试创建临时数据库实例。

HTTP、目录查询及授权配置测试使用 Bun 执行，本轮验证环境为 Bun 1.4.4。

```sh
bun test ./tests/migration/taxonomy-api.test.ts ./tests/migration/taxonomy-catalog.integration.ts ./tests/migration/taxonomy-client-http.integration.ts ./tests/migration/taxonomy-provision.integration.ts
```

后三项使用 `.runtime/dev-admin/socket-path` 对应的本地 PostgreSQL，测试校验数据目录后创建和清理独立测试数据库。HTTP 测试需要回环监听权限。

在 `xyuno-business-admin` 中执行 `npm test -- src/tests/taxonomy.test.tsx`。本地浏览器验证入口为 `tools/business-v0-local/verify-taxonomy-browser.mjs`，覆盖两个管理目标的新增、改名、停用、未保存关闭、请求结果未知后的原请求重试和窄屏展示。该脚本依赖本机浏览器路径、5175 管理前端、两个运行中的管理目标及本地测试凭据，并会创建最终停用的合成词条。
