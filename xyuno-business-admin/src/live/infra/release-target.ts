export type ReleaseTarget = Readonly<{ version: "v0" | "v1"; id: string }>;

/** Public build identity only: no addresses or credentials belong in VITE_* values. */
export function readReleaseTarget(config: Record<string, unknown>): ReleaseTarget | undefined {
  const version = config.VITE_RELEASE_VERSION;
  const id = config.VITE_RELEASE_TARGET_ID;
  if (version === undefined && id === undefined) return undefined;
  if ((version !== "v0" && version !== "v1") || typeof id !== "string" ||
      !new RegExp("^" + version + "-[A-Za-z0-9][A-Za-z0-9_-]{0,95}$").test(id)) {
    throw new Error("发行构建必须同时设置 VITE_RELEASE_VERSION=v0/v1 与同版本前缀的 VITE_RELEASE_TARGET_ID。");
  }
  if (config.VITE_BUSINESS_DEMO === "1" || (version === "v1" && config.VITE_ADMIN_AUTH_MODE === "legacy")) {
    throw new Error("发行构建不能启用演示数据或跨版本旧认证模式。");
  }
  return { version, id };
}
