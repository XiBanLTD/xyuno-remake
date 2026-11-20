# xyuno remake 开发约定

## 目录和范围

- 后续 Express + Drizzle 后端重写在 `/Users/markqin/xb-project/xyuno-remake/xyuno-backend` 开发；本文件约束此后端子树。
- 原 `/Users/markqin/xb-project/xyuno` 是对照源，不为本仓库重写自动同步修改。
- 现有业务后端及共享协议继续保留。用户于 2026-11-16 追加授权：在 services/service-admin-server 将 Python 管理后端重写为 Bun + Express + TypeScript + Drizzle，保持旧 API、权限、数据与操作流程；C++ 网关与独立 upstream_adapter.py 不改。管理前端尚未实现。
- 保留现有业务功能、接口协议、账号隔离、幂等、事务、任务恢复、账本函数和能力开关状态。
- 技术方向已确定为 Express 5 + Drizzle ORM + TypeScript。用户已明确授权先实施基线迁移，完整 P0 后置；允许代码改造、安装依赖和隔离回归，不代表获准生产部署。受影响代码仍需做针对性的等价验证。
- 复制基线不代表迁移完成。实施计划和已知外部依赖见 `docs/BACKEND_REWRITE.md`。
- 不把旧项目镜像要求机械应用到本仓库；本仓库只有独立业务实现，不要求复制或修改原项目的 `webapp2/backend`。
- 不复制生产凭据、数据库、运行状态及 node_modules。测试使用隔离数据库和受控上游；不能启动新调度器连接原生产业务库。

## 后端改造硬约束

- 旧有业务流程和业务逻辑严禁更改。保持校验与调用顺序、事务边界、状态流转、幂等、权限、重试、外部副作用、失败处理和接口协议；疑似旧 bug 与优化机会单独记录，不混入改造。
- 严格分 API 层、业务层、数据层。API 不查库；业务依赖 Repository/UnitOfWork 等接口，不依赖 Express、Drizzle、pg；数据层不编排业务或外部服务调用。
- 必要时采用 Repository、Unit of Work、Service/Use Case、Adapter、已有供应商分支的 Strategy 及组合根注入；不引入没有实际用途的抽象、通用 BaseRepository 或新业务模式。
- 高并发需单独评估 HTTP、WS、数据库、任务和上游容量。保持已有限额、队列、锁与权限时效，不以性能优化名义改变流程。
- 未完成跨进程会话吊销、任务取消/通知、后台任务归属及总连接预算设计和验证前，禁止直接启用 cluster/PM2 多实例。保留唯一业务调度器约束。
- 每批迁移对照旧版输入输出、数据结果和外部副作用，核心测试不可用 skip 充当通过。完成标准和各阶段门槛以 `docs/BACKEND_REWRITE.md` 为准。

## 第二轮计划审查约束

- 执行前同时阅读 `docs/BACKEND_REWRITE_REVIEW.md` 和 `docs/BACKEND_REWRITE_STAGES.md`；P0 完整摸排按用户最新决定后置，阶段清单保留作后续验收；当前实施进度见 docs/records/remaining-ts-drizzle-20261116/README.md（前两批记录保留历史对照），不得把兼容运行称为全量迁移完成。
- 保留“业务错误但提交失败计数”与“异常回滚”两种原行为；素材prepare/OSS/finish不能合成单事务。事件全局锁与序号提交顺序不可擅改。
- 持久对话WS断开与音色HTTP流断开的取消语义不同，必须逐通道保持。同步 `/v1/chat/completions` 不改成202任务接口。
- 业务层不透传req/res或ORM类型；HTTP/WS错误映射属于API；UoW不得逃逸到全局仓储或新连接。
- 生命周期疑似旧缺陷、跨schema事件锁竞争、池等待影响续租、总上传内存需单列验证。发现旧问题只记录，不在重构中悄悄修复或用强制退出掩盖。

## Dialog 统一交互规范

未来若涉及界面：遮罩、关闭按钮、Esc、取消共享关闭检查；未修改直接关闭。实际待提交数据有变化时提示「有未保存的修改，关闭后将放弃这些修改。」，按钮为「继续编辑」「放弃修改」。继续编辑保留输入，放弃才重置；改回初始值不提示。异步初始化、只读详情、搜索、分页不算修改。上传、提交及结果未确认期间保留关闭限制；保存成功业务关闭不提示。验证重新打开及全部关闭路径。

## Icon 图标来源

未来新增或调整图标优先 IconMCP，先 search_icons 后 get_icon，保持同界面风格一致，按项目惯例保存本地并保留许可声明。MCP 不可用可查官网，仍不可用沿用已有图库并如实说明。不要批量替换现有图标。
