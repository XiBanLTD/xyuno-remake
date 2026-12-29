# xyuno remake 工作区约定

- 工作区根目录 `/Users/markqin/xb-project/xyuno-remake`，原 `/Users/markqin/xb-project/xyuno` 仅作旧实现对照，不自动修改。
- `xyuno-backend/`：当前Express + TypeScript + Drizzle后端及协议/测试/记录；其子树继续遵守 `xyuno-backend/AGENTS.md` 的业务与三层边界约束。
- `xyuno-business-admin/`：业务运营管理前端；`xyuno-service-admin/`：服务资源与技术控制前端。两个新前端使用React + TypeScript + Vite + shadcn/ui，参考satnaing/shadcn-admin。
- `xyuno-player-web/`：玩家端（2026-12-29 决定）。以 V4（`/Users/markqin/xb-project/xyuno-v2`，只读）的 `apps/player-web` 与 `packages/web-shared` 为基线复制，只复制源码，不带 V4 的 `.git`、凭据和生产配置，改接 v1 Client。它是 Vue 3 + Vite，沿用 V4 玩家端的界面设计，不适用管理端的 React + shadcn/ui 与 `docs/ADMIN_UI_GUIDELINES.md`；包管理仍用 bun。`xyuno-client/` 的 React 用户端与 `legacy/` 冻结，仅作追溯。实施设计见 `docs/PLAYER_WEB_ON_V1_DESIGN_20261229.md`。
- 两个管理端已有实际页面与共享 UI；实施入口见 `docs/ADMIN_REWRITE.md`、各目录 `README.md` 与 `PLAN.md`，按实际代码与对应验收记录确认完成范围，不把历史规划、目录存在或构建成功称作全量迁移完成。
- 更换前端不得更改旧业务流程、权限、租户隔离、幂等/revision、分页、异步任务和结果未知时的处理。管理凭据与用户SK分开；不沿用模板fake登录或默认Clerk替换旧认证。
- service-admin同时面对旧Python控制面与Node技术API，分别适配；Python 管理后端已获追加授权重写，在 xyuno-backend/services/service-admin-server 逐接口实施，未完成前不得替代旧服务或误称全量完成；C++ 与独立 Python 资源适配器保持不动。
- 保留根Git仓库，不建立嵌套Git，不自动部署，不复制生产凭据。依赖和版本按各应用锁文件管理，前端初始化不自动升级后端依赖。
- 包管理与脚本一律用 bun，不用 npm/npx：安装用 `bun install`、`bun add`，运行脚本用 `bun run <script>`，执行包内命令用 `bunx`。只有 `package-lock.json` 的应用首次改用 bun 安装会生成 `bun.lock`，按锁文件迁移单独提交，核对解析出的版本不变后再删除旧锁文件。
- 历史records里的绝对路径保留执行时事实；新命令使用xyuno-backend路径。

## Git 提交、推送与合并规则

- 2026-12-14 起，remake 统一使用本地 `mark` 开发，不再按日期建立或切回旧开发分支。原版 xyuno 的 1212 对照点为 `fddef8b7ccbcc423822d7b795380c144cbaa9fc8`，只读核对。执行入口为 [v1 架构](docs/V1_ARCHITECTURE_1212.md) 和 [统一 TODO](docs/BUSINESS_ADMIN_V1_REVIEW_CHECKLIST.md)。

- GitHub/GitLab 的已确认地址与历史差异见 `docs/REPOSITORY_REMOTES.md`；地址缺失时先查该记录和本地配置，再查历史，不重复索取用户已提供的信息。
- 一个功能一个独立 commit；只纳入该功能相关改动，不混入其他功能或工作区中已有的无关修改。
- 每完成一个 commit，立即将同一个 commit 分别 push 到 GitHub 和 GitLab 两个仓库的 `mark` 分支；两端均确认成功后才算完成该次推送，不积攒多个功能后再统一 push。
- 推送前核对两个远端的实际 URL 和目标 ref，每次显式指定 `mark`。缺少任一仓库地址或远端配置时，先获取明确地址并补齐配置，不猜测 GitLab 地址，也不将单端成功称为双端完成。
- 永远只 push 到远端 `mark` 分支，禁止直接 push 到 `dev`，禁止将同一改动分别推送到 `mark` 和 `dev`。不得使用可能顺带更新 `dev` 的 `--all`、`--mirror` 或多分支目标推送；当前分支或 upstream 为 `dev` 不构成例外。
- 只有用户明确决定 merge 后，才执行该次合并；“提交”“push”“完成开发”不代表授权 merge。用户授权合并到 `dev` 时，通过托管平台 PR/MR 合并，不以本地 merge 后 push 到 `dev` 代替。
- 同一项工作不重复执行。双端推送中若一端成功、另一端失败或结果未知，先核对已有提交及两端远端分支状态，只补推尚未成功的目标，不重复创建 commit；涉及合并时同时核对 PR/MR 状态，不盲目重试。

## Agent 分工

- 按当前使用的工具选配置：在 Kiro 中使用 Kiro 的 agent 配置（`.kiro/agents/`）；在 Codex/GPT 中使用下列 Codex/GPT 配置。两套配置互不替代，不把一方的模型或角色名套用到另一方。
- Kiro 配置：编码实现交给 `sonnet-coder`（`claude-sonnet-5.5`）；文档与核心设计交给 `opus-designer`（`claude-opus-5.5`）。spec 任务的状态仍由编排方维护。
- Astra 6（`gpt-6-astra`）负责文字工作与设计，包括需求整理、文档撰写和方案设计。
- Sol 6.1（`gpt-6.1-sol`）负责代码编写与设计，包括实现、修改、代码审查和技术设计。
- 涉及代码实现的任务由 Sol 6.1 承担；纯文字与设计任务由 Astra 6 承担。设计工作两者均可参与，按任务内容分工。
- 执行分工时使用实际模型配置：文字与设计使用 `docs_writer`（`gpt-6-astra`）；编码委派使用 `default`，显式指定 `model: "gpt-6.1-sol"` 和 `fork_turns: "none"`，并在任务消息中提供必要上下文。不要使用固定为 Astra 6.2 的 `worker` 角色。仅修改文字约定不代表已切换模型；不能切换时如实说明，不以其他模型代替。

## 编码与异常处理

- 不加入过度防御性编码。对外部输入、系统边界和必要的业务约束做好边界检查与校验；已校验的内部数据不逐层重复检查。
- 遇到无效输入或无法继续的状态，适度抛出语义明确的异常，由既有错误处理边界统一映射与处理。只在能够恢复、补充必要上下文或释放资源时捕获异常，不吞错或用默认值伪装成功。
- 不为假设中的风险堆叠兜底、静默降级、重复重试或无实际需要的抽象。保留业务要求的权限、租户隔离、幂等、事务及结果未知时的保护，不借简化代码改变现有业务语义。

## UI 组件规范

- 新建或修改管理端页面前，先读 `docs/ADMIN_UI_GUIDELINES.md`，选当前路由使用的同类样板，再按其组件选择、CSS 边界、状态与验收清单实施；不从历史原型复制业务逻辑。
- 新建或修改界面时，优先复用项目现有共享组件及 shadcn/ui 或 Base UI 组件；已有组件能力覆盖的基础交互不重复手写。
- 上传、选择等控件须统一样式、中文文案和状态展示。原生 input 可作为底层实现，但不得直接露出未适配的浏览器原生控件，例如文件上传的 `Choose File` / `No file chosen`。
- 交付前检查受影响界面的视觉一致性、语言，以及键盘操作、禁用、加载等必要状态。
- Dialog、抽屉和配置表单在空间足够时优先采用双列布局：左侧标题及说明文字左对齐，右侧放置对应组件，同一表单的字段列宽保持一致；普通文本域、上传和开关也遵循此规则，窄屏或宽内容确有需要时可改为上下布局。

## Dialog 统一交互规范

未来若涉及界面：遮罩、关闭按钮、Esc、取消共享关闭检查；未修改直接关闭。实际待提交数据有变化时提示「有未保存的修改，关闭后将放弃这些修改。」，按钮为「继续编辑」「放弃修改」。继续编辑保留输入，放弃才重置；改回初始值不提示。异步初始化、只读详情、搜索、分页不算修改。上传、提交及结果未确认期间保留关闭限制；保存成功业务关闭不提示。验证重新打开及全部关闭路径。

## Icon 图标来源

未来新增或调整图标优先 IconMCP，先 search_icons 后 get_icon，保持同界面风格一致，按项目惯例保存本地并保留许可声明。MCP 不可用可查官网，仍不可用沿用已有图库并如实说明。不要批量替换现有图标。

## 界面备注偏好

- 永远不要添加“本地审计数据集、历史快照与脱敏模拟、虚拟账号不代表真实行为或检测、汇总仅反映当前数据集”等同类备注或同义免责声明。用户原文与长期记忆见 [界面备注偏好](memories/ui-copy-preferences.md)。
