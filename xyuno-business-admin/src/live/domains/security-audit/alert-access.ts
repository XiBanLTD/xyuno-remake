import type { Row } from "../../infra/api";
import { canReviewRisk } from "../../security-audit-access";

export const alertNoticesPath = "product/security-audit/alert-notices";
/** Alert messages follow the same review permission as the alert list. */
export const mayFollowAlerts = (profile: Row) => canReviewRisk(profile) || profile.role === "superadmin";
