import { str, type Row } from "./infra/api";

/** Restricted safety-risk review: superadmin, or a tenant dealer/reviewer granted product.security-risk.review. */
export const canReviewRisk = (profile: Row) =>
  profile.role === "superadmin" ||
  (["dealer", "reviewer"].includes(str(profile.role)) && !!profile.tenant_id &&
    [profile.permissions, profile.capabilities].some(
      (value) =>
        Array.isArray(value) && value.includes("product.security-risk.review"),
    ));
