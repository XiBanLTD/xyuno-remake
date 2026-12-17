import type { Row } from "../../infra/api";

export function canAuditAccess(profile: Row | undefined, action: "content" | "export") {
  return profile?.role === "superadmin" || [profile?.permissions, profile?.capabilities].some(
    values => Array.isArray(values) && values.includes(`product.security-audit.${action}`),
  );
}
