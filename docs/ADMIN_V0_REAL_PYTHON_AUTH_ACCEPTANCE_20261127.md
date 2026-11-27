# Business Admin v0 真实旧 Python 认证本地验收

日期：2026-11-27。状态：真实旧 Python 认证与旧 Node 业务链路的本地矩阵 49/49 通过；Business Admin 全套测试 298/298 通过。未提交、未推送、未部署，未操作生产数据。

本记录接续[限定写接入记录](ADMIN_V0_WRITES_ACCEPTANCE_20261127.md)。此前记录使用控制面协议 fixture，是当时实际执行的历史事实；本轮停用该 fixture，以旧 Python 原认证处理器验证身份、权限和生命周期。不能将本次限定认证验收表述为完整旧控制面、全部管理功能或生产验收。

同日后续见[Dialog 与 v1 真实认证、双版本隔离验收](ADMIN_V1_AUTH_DIALOG_ACCEPTANCE_20261127.md)：补充本记录遗留的 Service Admin Dialog 焦点恢复、v1 真实登录与版本切换回归。下文测试数、失败项和未验边界保留为本轮执行时事实，当前进展以后续记录为准。

## 1 实际环境与身份来源

| 入口 | 当前实现与隔离范围 |
| --- | --- |
| `127.0.0.1:5175` | 用户当前 Business Admin Vite 页面；v0 认证与业务代理分别指向 19190、18084 |
| `127.0.0.1:19190` | 原位导入旧仓 `apps/webui/server.py` 的 Console、Handler 及 Tenancy，执行原 root 比较、MK 摘要、角色、期限、吊销和启停认证 |
| `127.0.0.1:18084` | 原位运行旧 Node API 与原 contracts，沿用此前同一个随机隔离 PostgreSQL 库和两条限定写白名单 |
| Python 状态 | remake 的 `.runtime/business-v0-local/python-control-plane` 独立 SQLite 与随机合成初始化材料；不读取旧仓运行凭据或生产状态 |

Python 初始化原 Console 对象，但本地入口只开放 bootstrap/access，access 仅允许 `create_dealer`、`rotate_login`、`disable_dealer`。全部 Python 出站 socket 连接被阻断；旧 Node 只可出站访问本地 bootstrap。没有重写认证业务或伪造 root/dealer 响应，也没有开放云同步或其他控制面操作。

启动记录确认 Node PID 36149、Python PID 36153 的工作目录均为 `/Users/markqin/xb-project/xyuno-remake`。重复启动被拒绝；核对旧父进程后停止并重启，保留同一数据库和 metadata。PID 为执行时记录，后续启停须重新核对。v1 服务与前端不属于该工具的启停范围。

## 2 真实认证与权限矩阵

可复现入口和限制见[本地工具说明](../tools/business-v0-local/README.md)。脱敏证据为 `.runtime/business-v0-local/auth-verification.json`（49/49）和 `startup-verification.json`；不含 Token 明文。

| 场景 | 实际结果 |
| --- | --- |
| root 与真实 dealer 准入 | 原 Python bootstrap、旧 Node session 和当前 Vite 代理成功；dealer 身份与租户来自真实 Python |
| 缺失、非法管理 Token | Python、Node、Vite 三段均返回 401 |
| 设备 SK 冒充管理凭据 | 调用原 Tenancy 创建的测试设备 SK 在三段均返回 401 |
| dealer 管理权限 | dealer 创建 dealer 返回 403；不伪造旧 Python 未提供的普通 admin 角色 |
| 租户读取隔离 | 本租户详情 200；跨租户详情 404，列表内容保持租户隔离；通过 Vite 重验 |
| 账号限定写 | dealer 经 Vite 停用、恢复本租户测试账号成功；跨租户写 404 |
| 作品审核限定写 | 跨租户决定 404；本租户驳回 200，并从 PostgreSQL 读回结果 |
| 原生受限运营身份 | 旧 Node `mk-ops` 摘要认证返回 `review_tickets`；审核列表 200、账号列表及代理请求 403；此身份不冒充 Python 管理角色 |
| 停用与恢复 | 真实 HTTP 停用后，Python、Node、Vite 下一次顺序请求均 401；恢复后准入成功 |
| 轮换与吊销 | 真实 HTTP 轮换后，原 key 被旧业务标记 revoked，三段拒绝旧 Token，新 Token 准入成功 |
| 过期 | 仅将本次测试 key 的独立 SQLite 期限设置为过去，再经原认证链验证三段均 401；没有新增过期 API |

旧 Node 的 `productAdministrator` 每次请求调用 bootstrap，没有该路径的认证缓存；上述生命周期结果是“下一次顺序请求生效”，不代表验证了并发中的所有时序。测试每次添加独立标记的合成 dealer、业务账号及审核数据，不重置此前浏览器种子。

设备 SK 准备直接调用原 Tenancy，避开 Console 云同步包装；凭据拒绝本身仍通过真实 HTTP 链路验证。管理 Token 文件只保留在本地、权限为 600，未写入文档、Git 或截图。

## 3 UI 回归修复与验证

此前 `ui.test.tsx` 的 56/59 是旧轮次结果，本轮 59/59 通过。共享列编辑器原本嵌入末列表头，隐藏末列后跨表头重挂载会关闭非受控 Popover；现由 hook 保留受控打开状态，使用户可以继续操作“恢复默认”。新增测试覆盖业务端和服务端的隐藏末列、保持展开、恢复默认、Esc 关闭与焦点返回、重新打开及触发器关闭。

作品附件、账单预留及工单通过时间按当前列配置默认隐藏，测试改为先通过真实列选择显示，再执行原排序、分页、过滤与时间断言。没有为了通过断言改变这些默认列配置。

全量回归另发现绑定手机号成功／429 分支分别两次采样时间，跨毫秒时会将 23 秒显示为 24 秒；改为同一次时间采样计算截止时间和当前显示，保留 23 秒断言，并以递增毫秒采样稳定覆盖该问题。

| 检查 | 结果 |
| --- | --- |
| Business Admin 类型检查 | 通过 |
| Business Admin `npm run build` | 最终代码构建通过 |
| Business Admin 完整测试 | 51/51 文件、298/298 测试通过，无跳过，含本地代理测试 |
| 已包含的重点用例 | UI 59/59、共享列 12/12、审批时间 2/2 |
| Service Admin 类型检查 | 通过 |
| Service Admin 测试 | 47 项中 46 通过；仍有 1 项既有 Dialog 焦点恢复失败。本轮未修改该 Dialog，不称服务端全套通过 |

当前 `http://127.0.0.1:5175` 已完成以下浏览器验收：

| 场景 | 实际结果 |
| --- | --- |
| root 登录 v0 | 真实 Python root 准入，进入概览并读到旧 Node 隔离库统计 |
| dealer 登录 v0 | 使用真实 Python 签发的 dealer Token，账号列表仅显示本租户一条测试账号 `acct_auth_567115bae459` |
| 列编辑与关闭 | 取消最后一列“详情”后弹层仍展开；恢复默认后按 Esc 关闭，焦点回到“编辑列”按钮 |
| 退出与版本切换 | 退出并切换版本后回到登录页，Token 输入为空；切到 v1 正常显示密码、手机号验证码、Token 三种登录方式，未携带 v0 凭据 |

自动化代理测试也证明当前 5175 的认证／业务请求到达上述真实服务。本轮没有重新完成 v1 的真实后端浏览器登录，也不替代完整浅深色、窄屏、键盘和失败分支浏览器矩阵。

## 4 保留边界

v1 的既有认证与运营链路保持，Business Admin 全套回归通过；不能据此声称 v1 所有登录方式均已重新进行真实后端浏览器验收。v0 仍只开放账号一次补录／启停及作品审核两类写入口，不开放其他旧管理写模块。退出 v0 仍仅清除浏览器持有的长期 Token，不宣称服务器 Token 被退出动作吊销。

此前 fixture 的只读和限定写报告继续作为历史协议证据，当前入口不再读取 `test-principals.json`；不要用旧 fixture 身份脚本的结果替代真实 Python 认证。用户 `/api/v0/*`、全控制面功能、真实上游、生产与完整视觉矩阵仍未验收。
