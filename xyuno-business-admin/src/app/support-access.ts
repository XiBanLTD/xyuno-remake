import { canManagePrompts } from "@/live/domains/prompts/access";
import type { Row } from "@/live/infra/api";

// Restricted support identities reach only these modules; the menu and the route guard share this list.
export function supportModules(profile: Row): string[] {
  const riskReviewer = profile.role === "reviewer" && [profile.permissions, profile.capabilities]
    .some(value => Array.isArray(value) && value.includes("product.security-risk.review"));
  return ["reviews", "tickets", ...(riskReviewer ? ["content-audits", "user-safety"] : [])];
}

const superadminOnly = new Set(["work-categories", "recommended-tags", "service-connections", "data-access", "benefits", "purpose-prices", "payment-offers"]);
const promptModules = new Set(["prompts", "prompt-bindings", "prompt-exports", "prompt-sends"]);
// An operator who is not a superadmin sees these pages only with the permission granted to their identity; the server decides all the same.
const permissionModules: Record<string, string> = { badges: "product.badge.manage", notices: "product.notice.send" };

// v1 menu visibility mirrors page-level rules that the pages already enforce; the server stays authoritative.
export function canSeeV1Module(profile: Row, id: string): boolean {
  if (superadminOnly.has(id)) return profile.role === "superadmin";
  if (promptModules.has(id)) return canManagePrompts(profile);
  const permission = permissionModules[id];
  if (permission) return profile.role === "superadmin" || [profile.permissions, profile.capabilities].some(value => Array.isArray(value) && value.includes(permission));
  return true;
}
