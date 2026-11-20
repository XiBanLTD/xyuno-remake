# 芯宇宙共享协议

本包只包含可在浏览器、兼容后端和独立业务服务之间复用的纯协议和校验：角色卡预算、上下文策略、变量、内心 OS、语义正文、展示层和任务状态。

这里不能放数据库访问、HTTP、OSS、SK、License、模型凭据或任务调度。业务服务通过 `@xinyuzhou/contracts` 引入；前端需要的类型或纯函数也应从这里扩展，避免复制一份实现到 `webapp2/backend` 和 `services/xinyuzhou-api`。
