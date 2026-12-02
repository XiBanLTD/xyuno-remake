# 用户内容审计对话范围补充

任务：SECURITY-AUDIT-20261202。基线：根仓库 `b3239b8`。状态：代码、编译及新增隔离数据库用例通过；真实接口运行验收因 HTTP 502 未通过，不称新增范围已在实际 API 验收。

用户将卡片审计、用户对话审计合并为两个页签后，对话页签需要覆盖未关联对话及未知环节，同时排除卡片自身内容。新增查询值 `kind=conversation_content`；原 `all`、`card`、`card_context`、`conversation` 语义保持。

- 入口：管理 API `GET product/security-audit/records` 与 `GET product/security-audit/records/export`。API 层现有查询校验白名单增加新值，其余参数、校验顺序与错误映射不变。
- 数据层：共用筛选使用 `service_code IS DISTINCT FROM 'card_security_check'`，排除卡片内容审核并保留其他服务及 SQL NULL。列表、总数及导出使用同一筛选；不在客户端分页后过滤。
- 权限与数据边界：既有管理角色、租户限制和导出上限保持；只读查询，无数据库迁移、写操作、锁或事务边界调整，无上游调用或任务调度变更。失败沿用现有错误边界。
- 修改位置：`services/xinyuzhou-api/src/api/security-audit/admin.ts`、`src/data/security-audit/repository.ts`、`tests/split/security-audit.test.ts`。端口接口 `AuditFilter.kind` 已为 string，无需修改。

验证：`services/xinyuzhou-api` 中 `npm run build` 成功。新增用例 `conversation content scope excludes card content but keeps unlinked and unknown stages in counts, pagination and exports` 验证未关联输入、输出、未知服务保留，卡片排除，分页总数、导出及租户限制，以及旧 all 总数兼容。

既有开发 PG socket 拒绝连接，尝试启动报告已有共享内存占用，未强制处理。随后在 `/private/tmp/xyuno-content-scope.kJ3TeG` 初始化独立 PG，仅监听独立 Unix socket、端口 25439。临时 Bun preload 只替换测试 helper 的数据库连接配置，实际执行原新增用例、迁移及 PgAuditStore SQL。命令：`bun test --preload /private/tmp/xyuno-content-scope.kJ3TeG/preload.ts tests/split/security-audit.test.ts --test-name-pattern 'conversation content scope'`。结果：1 通过、0 失败、13 非目标用例过滤；非全套后端回归。测试后已停止本次独立 PG。未连接业务数据库，未停止其他数据库实例。

运行核验：主交付在实际 Chrome 访问 `/content-audits?tab=conversation&audit_demo=0` 时真实接口返回 HTTP 502，阻断运行验证。已确认 5175 的 Vite 进程 85662 及父进程 85642 使用 `BUSINESS_ADMIN_API_TARGET=127.0.0.1:18187`，Vite 的 `/admin/v1` 代理指向 18187，认证默认指向 18086；18187 存在 Bun 进程 91501 监听，不能将 502 推断为端口未启动。18087 属于旁路旧进程组。未重启或终止任何原 API，未改数据库凭据或调度。页面已恢复 fixture 模式并返回审计总览；fixture UI 已验收，独立 PG SQL 测试通过仅证明该隔离环境中的查询行为，不表示真实接口运行态已验收。
