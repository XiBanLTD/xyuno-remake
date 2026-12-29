# 共享协议

浏览器和服务端通过 `@xinyuzhou/contracts` 共用纯函数、校验与类型声明。对外入口由 [package.json](package.json) 的 exports 明确列出。

- [业务路由](runtime/api-paths.mjs)确定聊天服务接收的路径。
禁止在协议包内访问数据库、网络、对象存储、模型凭据或任务调度。变更字段时核对调用双方、缺省值、非法输入和持久数据的读取兼容性。检查范围见[验证门禁](../../docs/verification/verification-checklist.md)。
