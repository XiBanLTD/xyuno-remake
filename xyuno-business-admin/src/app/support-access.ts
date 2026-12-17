import type { Row } from "@/live/infra/api";

// Restricted support identities reach only these modules; the menu and the route guard share this list.
export function supportModules(profile: Row): string[] {
  const riskReviewer = profile.role === "reviewer" && [profile.permissions, profile.capabilities]
    .some(value => Array.isArray(value) && value.includes("product.security-risk.review"));
  return ["reviews", "tickets", ...(riskReviewer ? ["content-audits", "user-safety"] : [])];
}
