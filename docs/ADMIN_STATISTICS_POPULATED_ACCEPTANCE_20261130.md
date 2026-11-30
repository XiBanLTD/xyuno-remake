# 用户数据统计有数据验收

2026-11-30。当前实际运行目录为 `/Users/markqin/xb-project/xyuno-remake/xyuno-business-admin`，5175 的 Vite 进程 cwd 已核对。沿用当前统计页、共享 ReportTable 和图表配色样板。本次仅修改本地源码，没有写入业务数据、合并或部署。

## 调整

- 移除筛选区及内容存量区重复的筛选范围说明；保留期间/当前存量标题、统计截至时间、指标 help、回填与异常提示。
- 用户明细删除重复的排序指标下拉框，保留历史 sort query、表头服务端排序、方向提示及条件变化后游标重置。
- 用户与租户拆为独立列。原 `user` 列 ID、账号详情/未关联账号下钻及租户作用域不变；新增 `tenant` 列默认显示，沿用现有列偏好读取机制，不重置用户已保存的其他列设置。账号状态留在用户列。

## 实际执行

独立 Playwright Chromium 上下文连接当前 `http://127.0.0.1:5175`，使用既有本地管理身份认证，统计请求全部只读。

- 真实历史范围 2026-11-01 至 2026-11-30：2,244 使用用户、26,385 请求、16 个有请求日期；补齐为30天时间轴。该范围无完整 Token 记录，默认请求柱图、hover 日期/请求数 tooltip、切换 Token 后明确缺数提示均通过，未知 Token 保持破折号。
- 公开模型/接入渠道/请求用途分组切换正常。
- 桌面1440与窄屏390、浅色与深色均检查；布局稳定后无整页横向溢出，密集表格在卡片内滚动。
- 真实用户明细总数3,615：独立用户/租户表头、账号链接正常。带历史 `sort=request_count:asc` 进入，翻至下一页后点击请求数表头，实际请求为 `sort=request_count:desc` 且无旧 cursor，页面方向提示为降序。
- 无 JavaScript 页面异常。

真实数据没有已知 Token，故仅在独立浏览器上下文拦截统计响应补测：正 Token 柱图、混合未知日期、键盘聚焦 tooltip、指标切换、极长模型标签。模拟响应没有写入数据库、应用源码或用户浏览器；截图文件名包含 fixture，不视为真实 Token 数据。

浏览器证据（本机临时文件）：`/tmp/xyuno-statistics-review/verification.json`。真实截图为 `real-desktop-dark.png`、`real-desktop-light.png`、`real-desktop-tooltip.png`、`real-mobile-light.png`、`real-mobile-dark.png`、`real-users-header-sort.png`；模拟截图为 `fixture-desktop-tooltip.png`、`fixture-mobile-long-label.png`，均在同目录。认证临时文件不纳入仓库。

`npm run build` 与 `npm test -- src/tests/data-statistics.test.tsx` 通过（2项）。构建已有大包提示；本次没有扩大代码分包范围。
