# Prompt UI 真实浏览器视觉验收

日期：2026-11-29。入口 `http://127.0.0.1:5175`，实际进程工作目录为本工作区 `xyuno-business-admin`。使用本机已有 Playwright 与 Chromium headless shell build 1248；没有使用 CUA，没有复制项目或读取用户 Chrome 凭据数据库。

## 真实性与数据边界

- 使用项目启动脚本指定的本地开发管理认证，经真实页面 Token 登录；凭据不写入本记录、截图或提交。独立浏览器上下文，不改变用户现有浏览器会话。
- 方案列表首先使用真实服务，只读截图确认实际数据、状态/版本 Tag 和操作区。
- 丰富的版本、长标签、变量、记录结果等视觉场景，通过浏览器 route 拦截 `/admin/v1/product/prompts*` 返回合成夹具。页面源码、CSS、组件、认证仍来自当前 5175；这些场景不是后端持久化或外部发送验收。
- 新建未提交，正文编辑与排序仅作用于浏览器合成数据。导出下载使用拦截响应，不生成真实记录；未修改原方案或其他业务数据。

## 范围与结果

代表视口为桌面 `1440 × 1050`、窄屏 `390 × 844`。深色先通过真实主题菜单选择「墨蓝」确认，再用 ThemeProvider 的跟随系统模式切换媒体主题；截图等待动画/颜色过渡稳定，不以临时改 class 的中间状态作为验收结论。

| 场景 | 已执行结果 |
| --- | --- |
| 三个路由 | `/prompts`、`/prompt-exports`、`/prompt-sends` 的列表、工具栏、Tag、分页与操作区截图通过 |
| 新建、标签 | 新建宽窄屏、标签筛选/选择/编辑、未保存继续编辑及放弃路径通过；不提交真实创建 |
| 段落编辑 | 桌面/窄屏正文、右侧属性、长文本、变量高亮截图通过；真实键盘补全、原生撤销、手柄拖拽和上移恢复通过 |
| 编辑 Tab | 变量、配套配置、完整预览截图通过；方向键切换、非法 JSON 原文和模式跨 Tab 保留通过 |
| 发布与版本 | 保存新版本的变更预览、版本差异宽窄屏截图通过；未向真实后端发布 |
| 导出 | 模板模式无填值输入，填值模式双列/窄屏单列、只读预览、专属关闭确认通过；非法数值禁用下载、导出中按钮及取消禁用、成功后直接关闭通过 |
| 第三方读取 | 接入说明、长 URL/curl 示例与底部操作，桌面及窄屏截图通过；未请求外部服务 |
| 记录详情 | 导出/发送详情、长文件内容与校验值换行截图通过；结果成功/进行中/失败/未知的语义颜色可读 |

稳定截图中页面 `scrollWidth` 均未超过视口宽度；长弹窗内容在自身区域滚动，窄屏下载与取消按钮可滚动到达。版本差异在窄屏保留双列对照，文字自然换行，没有为视觉统一改写对照语义。最终完整矩阵 9 组场景通过，修复后编辑器/导出 2 组重点重验通过，均无 `pageerror`。

## 发现与修复

导出下载原先是内容区域中的全宽中性按钮，与模块标准 Dialog 主操作不一致。本轮仅将其移到 `GuardedDialog` 底部，与「取消」并列，使用已有主按钮样式。下载仍调用原函数，固定已发布版本的渲染校验继续控制禁用，模板/填值参数和进行中关闭保护保持。

初期手动切 class 后立即截图、弹窗动画中测量宽度，以及连续点击未等待确认层退场，产生过中间态异常。经真实主题切换并等待稳定后不再复现，没有据此修改主题、布局或共享关闭守卫。

验证：本轮 `src/tests/prompts.test.tsx` 45 项通过，`npm run typecheck` 通过。前轮六项整改的 55 项定向回归结果保留，本轮没有将其表述为重新运行全量。

## 截图与脚本

临时证据目录：`/private/tmp/xyuno-prompt-visual/`。`summary.json` 为完整矩阵，`focused-summary.json` 为修复后重点重验；脚本 `matrix.mjs`、截图保留本机，未提交凭据或真实业务截图。

代表截图：

- `real-list-light.png`、`real-list-dark.png`：真实服务列表与实际主题切换。
- `editor-desktop.png`、`editor-mobile-dark.png`：编辑区宽窄屏。
- `variables-desktop.png`、`configuration-desktop.png`、`preview-invalid-desktop.png`：编辑 Tab。
- `create-mobile-dark.png`、`create-close-confirm.png`、`tags-metadata-desktop.png`、`tags-picker-desktop.png`：表单、标签与关闭确认。
- `version-diff-desktop.png`、`version-diff-mobile-dark.png`：版本对照。
- `export-filled-desktop.png`、`export-filled-mobile-footer-dark.png`、`export-loading-desktop.png`：修复后的主操作、窄屏底部可达与进行中保护。
- `thirdparty-mobile-dark.png`、`send-records-desktop.png`、`send-record-detail-mobile.png`：说明、记录及只读详情。

未覆盖所有设备、浏览器、键盘辅助技术、外部调用方和生产数据；本记录证明上述实际视口/主题的页面呈现与浏览器交互，不替代业务全链路验收。
