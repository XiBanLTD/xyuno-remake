# @xinyuzhou/service-rules

后端共享的服务间 API 目录与授权规则匹配，只给后端服务使用，不给浏览器或前端。

- `@xinyuzhou/service-rules/service-apis`：服务间 API 目录（稳定编号、模块、方法、路径）、`validateServiceApiIds`、`serviceApiRules`。
- `@xinyuzhou/service-rules/rules`：`compileRules`、`authorizedByRules`，把规则编译为路径匹配并按最具体条目判定。

两个入口都是无副作用的纯 TypeScript，不依赖 express、文件系统或环境变量，也没有运行时依赖。导出直接指向 `.ts`：bun 与 node（类型剥离，需 Node 22.18+）都能直接加载；`rules.ts` 对目录只用 `import type`，因此 node 加载时不需要解析 `.js` 说明符。包内新增运行时相互 import 前，先确认 node 仍可加载。

使用方在 `package.json` 里写 `"@xinyuzhou/service-rules": "link:<相对路径>/packages/xinyuzhou-service-rules"`，并通过 `bun install` 安装。通信节点没有 package.json，其测试用相对路径引用。发布包由 `scripts/package-server.ts` 随服务一起放进 `vendor/xinyuzhou-service-rules`。

```
bun install
bun run check   # tsc --noEmit
bun run test
```
