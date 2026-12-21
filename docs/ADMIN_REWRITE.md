# 两个管理平台的实施方向

> 当前入口：[webapp2 承接流程与文档导航](BUSINESS_ADMIN_WORKFLOW_GUIDE.md)。本页保留两端职责和日期演进；仅替换管理后台、普通用户前台沿用旧版的范围及接入测试安排按导航进入对应文档，不以早期原型或后端接入后置阶段作为当前计划。

> 2026-12-07 现状核对：两个管理端已有实际页面；业务端 package 已无 `dev:demo` / `build:demo`，当前连接真实服务，历史演示资料不作为运行入口。本次仅整理文档，未重新验收业务或部署。

> 2026-12-01 业务端结构更新：当前运行页面位于 `xyuno-business-admin/src/live/`，按 `auth/`（管理认证）、`infra/`（请求与读取基础）、`shared/`（跨领域组合）、`domains/`（业务领域）和 `compat/v0/`（旧目标适配）组织。运营页拆为控制器、列、工具栏、结果区与详情弹窗，由 `shared/operations/page.tsx` 组合；业务动作和表单归各领域。旧 `src/features/`、`src/mock/` 与 `src/demo/` 保留历史资料；演示运行入口已在 12 月 2 日移除，不能据目录存在使用旧演示命令。具体路径与未解除的 client UI／样式依赖见[业务端代码入口](../xyuno-business-admin/README.md#代码入口)。本次结构整理不代表全部页面已独立、全量测试通过或新增浏览器验收。

> 2026-11-27 客服会话增量：Business Admin 的 v0／v1 已共用会话界面，补普通文字回复及 5 秒轮询，关联审核工单保留独立入口。定向测试、两版真实管理 HTTP／业务事务与当前浏览器核心闭环通过；实际测试、适配和剩余边界见[客服会话验收记录](ADMIN_SUPPORT_CONVERSATION_ACCEPTANCE_20261127.md)。未部署，不代表全部 v0 业务已迁移。

> 2026-11-26 页面装修规范：两端已有实际页面和 `packages/admin-ui` 共享组件。后续页面统一遵循[管理端页面装修规范](ADMIN_UI_GUIDELINES.md)，先选当前页面样板，再复用组件与样式；下文早期“原型／后续抽共享 UI”属于历史方案。当前进展以各端 README、PLAN、源码及对应验收记录为准。本次只整理规范，没有批量改造或重新验收页面。

> 2026-11-20 业务管理端已接入内容大小、用户数据统计及模型用量聚合。存量统计需显式迁移，已有数据可分批回填。入口、指标、启用命令与后续范围见[用户数据、模型用量与内容大小统计设计](USER_DATA_STATISTICS_DESIGN.md)。已在本地 5175 开发环境完成迁移与回填，未部署生产。

> 2026-11-24 业务管理端验证码范围更新：本轮完善 `xyuno-business-admin` 已有的管理员验证码登录、手机号绑定／换绑、429 冷却与发送未知结果核实，并修正后端同请求回放的剩余冷却；复用现有短信服务与额度，不新增短信运营中心。方案与验证边界见 [登录与用户模块设计](ADMIN_AUTH_USERS_DESIGN.md)，配置与使用见 [管理认证首用指南](ADMIN_AUTH_STARTUP.md)。业务管理端定向测试 64 项、后端定向测试 5 项通过，均 0 失败；业务端构建与后端类型检查通过。未真实发送短信、真实渠道投递未验、未迁移生产或现有数据库、未部署；旧环境须显式使用 legacy 模式。

> 2026-11-17 business-admin 更新：18 个入口已接入拆分的 business-admin-server，完成旧字段/业务流程对照、隔离 PostgreSQL API 验收及关键浏览器流程验收。见 [功能对照](../xyuno-business-admin/docs/FUNCTIONAL_PARITY.md) 和 [一键启动](BUSINESS_STARTUP.md)。以下 2026-11-16 原型/规划段落属于历史阶段；本次没有修改 service-admin，也没有部署或宣称完成生产外部服务验收。

> 2026-11-16 后续范围更新：用户已授权将 Python 管理后端重写为 Bun + Express + TS + Drizzle。当前只读接口批次已在 `xyuno-backend/services/service-admin-server` 实施，未达到全量替换条件；下文旧 Python API 仍是兼容基准。C++ 与独立资源适配器不改，前端页面未在本批实施。


以下为 2026-11-16 历史阶段描述，不是当前状态：初版完成目录整理、旧平台功能对照和方案。随后按用户要求先实现 business-admin 的 18 个页面入口与本地假数据交互原型，使用 React / TS / Vite / shadcn/ui；真实 API、认证与权限仍待接入，未部署。service-admin 仍为规划阶段。具体进展与原型边界见 `xyuno-business-admin/README.md`，不将原型等同于生产管理平台迁移完成。

## 工程与职责

```text
xyuno-remake/                     # 同一个Git仓库
  xyuno-backend/                  # 原有remake内容；Node业务后端
    services/xinyuzhou-api/
    packages/xinyuzhou-contracts/
    docs/                        # 原后端计划与历史验证
  xyuno-business-admin/           # React/TS：内容、账号、交易、运营
  xyuno-service-admin/            # React/TS：服务资源与技术控制
  docs/ADMIN_REWRITE.md
```

管理端独立应用、独立菜单、独立构建和环境配置；首次实现先各自清晰落地，稳定后再抽共享UI/请求基础设施，避免现在引入通用权限引擎或过度抽象。共享数据契约未来可提取到仓库级packages，但本次不移动现有后端contracts子包，保持其file依赖与相对路径。

- business-admin → Express `/admin/v1/product/*`、注册邀请码等业务运营接口。浏览器侧 v1 统一使用同源 `/api/v1/*`，由代理改写到上述后端路径，见 [浏览器 API 前缀](../xyuno-business-admin/README.md#浏览器-api-前缀)；后端路径不变。
- service-admin → 原Python管理控制面 `/api/*`；另用独立客户端调用Node `/admin/v1/providers|models|capabilities|tasks|actions` 技术接口。UI归属调整不代表API或后台服务搬家。
- 原C++网关和Python控制面仍是现有系统依赖，本轮未重写、未复制其实现到新Node后端。

## shadcn-admin 可复用与必须替换的部分

已通过GitHub读取参考仓库 README、package.json、LICENSE、auth-store.ts、根路由；检查日期2026-11-16。仓库自述是后台UI集合而非开箱可用的完整业务starter。

| 参考部分 | 处理方式 |
| --- | --- |
| React + TS + Vite、TanStack Router | 作为两端技术方向；初始化时固定同一已核验提交和锁文件，不跟随浮动main自动升级 |
| shadcn/ui、Tailwind、Radix、主题与侧栏 | 保留视觉和组件组织思路，按两个平台的信息架构重新组织菜单 |
| TanStack Query / Table | 服务端查询与缓存、游标/分页表格；保留旧接口分页和过滤语义，不误套模板客户端全量筛选 |
| React Hook Form + Zod | 表单和边界校验；禁止擅自trim/coerce/drop字段改变提交语义，后端校验仍是权威 |
| Zustand | 仅承载界面状态和必要会话状态；不把服务器数据重复维护为另一份业务真相 |
| Recharts | 展示现有接口返回的统计，不在浏览器另算并修改业务指标口径 |
| 演示Users/Tasks/Apps、fake data | 替换为实际业务页面和真实适配层，避免混淆模板Apps与现有平台APP概念 |
| Clerk及示例auth-store | 不作为默认认证；接旧管理身份、bootstrap、权限和租户范围，不能直接用终端用户cookie代替管理员凭据 |
| Dialog/Sheet | 所有关闭入口走统一dirty检查；异步初始化、过滤分页不算修改；请求结果未确认时保留限制 |
| 图标 | 按项目约定优先IconMCP，新图标保存本地；参考组件已有图标体系保持一致，不批量替换 |
| MIT许可 | 真正复制模板源码时保留Sat Naing版权与MIT许可；本轮仅引用和规划 |

参考当前package声明React19、Vite8、TS6等，不据此升级后端当前TS工具链。前端初始化时验证Node兼容和依赖锁定，两个前端选择相同版本；后端保持现有已验证版本。

来源：
- https://github.com/satnaing/shadcn-admin/blob/main/README.md
- https://github.com/satnaing/shadcn-admin/blob/main/package.json
- https://github.com/satnaing/shadcn-admin/blob/main/src/stores/auth-store.ts
- https://github.com/satnaing/shadcn-admin/blob/main/src/routes/__root.tsx
- https://github.com/satnaing/shadcn-admin/blob/main/LICENSE

## 每个前端内部结构（2026-11-16 历史实施目标）

以下目录树保留早期设计，不作为当前搬迁或新增文件的模板。业务端按上方当前入口和领域目录实施，服务端以自身 README 与路由为准；QueryClient、React Hook Form 等规划项也不代表现有页面均已采用。

```text
src/
  app/                 # 路由、布局、QueryClient、环境与依赖组装
  features/<module>/   # 业务页面、表单、表格列、详情、query/mutation hooks
  api/                 # 各服务HTTP客户端、DTO、错误转换
  auth/                # 原会话接入、权限映射、路由入口守卫
  components/ui/       # shadcn原子组件
  components/shared/   # 可复用表格、确认弹窗、空态、分页
  lib/                 # 无业务副作用的工具
```

前端页面不直连数据库、不复制后端审批/计费规则。UI守卫只控制展示；每次写操作仍由既有后端鉴权、幂等、revision检查。两个应用的缓存键包含当前身份/租户；切换身份、退出时清缓存。服务管理端Python与Node用两个明确base URL/client，避免同名/api路由误发服务。

同源反向代理、部署前缀、现有管理凭据存放和跨站约束先按旧流程形成登录测试；若后续需要改成新的HttpOnly会话或增加BFF，作为单独变更评审，不能以换UI名义悄悄替换认证流程。错误响应保持旧code/details、Retry-After；幂等键随一次操作及重试复用，409刷新而不自动覆盖。

## 阶段与验收

| 阶段 | 工作 | 验收 |
| --- | --- | --- |
| A 基础壳 | 固定参考提交、保留许可、两独立React/TS应用、主题/侧栏/错误页、真实登录与bootstrap、两服务适配 | 无fake登录放行；角色菜单和直接URL访问验证；退出清缓存；build/typecheck通过 |
| B 只读页面 | 先业务总览/列表/详情，服务总览/APP/SK/设备/音色/只读数据查询 | 逐页字段/分页/过滤/状态与旧界面对照；无租户串数据；空态/错误/加载/移动布局 |
| C 写操作 | 按各平台PLAN逐模块接入审核、状态修改、配置、支付运营、设备/音色操作 | 重放不重复副作用，revision冲突正确；权限拒绝；Dialog未修改/修改/恢复原值/关闭/重新打开/进行中保护 |
| D 切换验收 | 页面清单与原平台核对、HTTP契约测试、浏览器关键流程、部署路径和回滚方案 | 旧有功能/流程都能定位到页面和测试；生产切换另行执行，不靠模板演示截图验收 |

对应的详细旧页面→API→权限→验收映射分别在两个管理端目录的 PLAN.md。旧端点中已有权限断言差异继续单列，不由前端自行“修正”。
