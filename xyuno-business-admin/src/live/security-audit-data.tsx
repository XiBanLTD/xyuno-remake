import { useAdmin } from "./auth/session";
import { useResourceRead } from "./infra/resource";
export const useAuditDemo = (): boolean => false;
export function useAuditData(path: string, _settings = false) {
  const { target } = useAdmin();
  const real = useResourceRead(target.version === "v1" ? "product/security-audit" + path : "", !_settings);
  if (target.version !== "v1") return { ...real, data: undefined, error: "此功能仅在 v1 管理环境提供。" };
  return real;
}
