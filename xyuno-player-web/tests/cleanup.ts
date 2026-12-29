// 测试里起的 Client、临时 PostgreSQL、桩服务的停止函数。bun 的 afterAll 在导入的模块里只属于第一个测试文件，
// 在 hook 里再注册会立刻执行，所以统一放进这里，由 bunfig.toml 的 preload（tests/setup.ts）在整次运行结束时一并停止。
export const cleanups: Array<() => unknown> = [];
export async function stopEverything() {
  for (const stop of cleanups.splice(0).reverse()) await stop();
}
