/** Exact old product GET routes. Keep in sync with the read-only UI, never a prefix proxy. */
export function isLegacyReadPath(path: string): boolean {
  if (/[#\\\x00-\x20\x7f]/.test(path)) return false;
  const [pathname] = path.split("?");
  if (pathname.includes("%") || pathname.includes("..")) return false;
  if (/^product\/(session|overview|dashboard|reviews|publications|creators|reports|tickets|withdrawals|activities|catalog|accounts|participations|earnings|prices|billing|invite-policy|registration-invites)$/.test(pathname)) return true;
  if (pathname === "product/review-links") return true;
  if (pathname === "product/tickets/events/ws") return true;
  // Authorized conversation reads also mark the current ticket read.
  if (/^product\/tickets\/[A-Za-z0-9_-]+(?:\/assets\/[A-Za-z0-9_-]+|\/receipt)?$/.test(pathname)) return true;
  if (pathname === "product/accounts/export") return true;
  if (/^product\/publications\/[A-Za-z0-9_-]+\/stats$/.test(pathname)) return true;
  return /^product\/(reviews|publications|creators|reports|withdrawals|participations|earnings|accounts)\/[A-Za-z0-9_-]+$/.test(pathname)
    && pathname !== "product/accounts/export";
}

/** Independent remake workflow runtime, scoped to the configured old authority. */
export function isLegacyWorkflowRequest(method: string, path: string): boolean {
  if (/[#\\\x00-\x20\x7f]/.test(path)) return false;
  const [pathname] = path.split("?");
  if (pathname.includes("%") || pathname.includes("..")) return false;
  if (method === "GET") return /^product\/(?:work-orders(?:\/[A-Za-z0-9_-]+)?|work-orders\/workload\/[A-Za-z0-9_-]+|workflows|reviewers(?:\/directory)?)$/.test(pathname);
  if (method !== "POST" || path.includes("?")) return false;
  return /^product\/work-orders\/[A-Za-z0-9_-]+\/(claim|assign|check|decide|reconcile|receipt)$/.test(path)
    || /^product\/workflows(?:\/[A-Za-z0-9_-]+\/(draft|publish|disable))?$/.test(path)
    || path === "product/reviews/sync" || path === "product/creators/sync" || path === "product/reports/sync";
}

/** Exact old writes and the separately routed workflow namespace. */
export function isLegacyAllowedRequest(method: string, path: string): boolean {
  if (/^product\/taxonomy(?:\/[A-Za-z0-9_-]+)?$/.test(path.split("?")[0]) && !/[#%\\\x00-\x20\x7f]/.test(path)) {
    if (method === "GET") return true;
    if (!path.includes("?") && (method === "POST" && path === "product/taxonomy" || method === "PATCH" && /^product\/taxonomy\/[A-Za-z0-9_-]+$/.test(path))) return true;
  }
  if (isLegacyWorkflowRequest(method, path)) return true;
  if (method === "GET") return isLegacyReadPath(path);
  if (/[?#%\\\x00-\x20\x7f]/.test(path) || path.includes("..")) return false;
  if (method === "POST" && ["product/accounts/batch-suspend", "product/catalog", "product/activities", "product/registration-invites", "product/cdk", "product/prices", "product/invite-policy", "product/dashboard/push-weights"].includes(path)) return true;
  if (["PATCH", "DELETE"].includes(method) && /^product\/registration-invites\/[A-Za-z0-9_-]+$/.test(path)) return true;
  if (method === "PATCH" && /^product\/(catalog|activities)\/[A-Za-z0-9_-]+$/.test(path)) return true;
  if (method === "POST" && (/^product\/(participations|withdrawals)\/[A-Za-z0-9_-]+\/decision$/.test(path)
    || /^product\/publications\/[A-Za-z0-9_-]+\/takedown$/.test(path)
    || /^product\/earnings\/[A-Za-z0-9_-]+\/settle$/.test(path))) return true;
  if (method === "PATCH") return /^product\/accounts\/[A-Za-z0-9_-]+$/.test(path)
    && !/^product\/accounts\/(create|batch-suspend|export)$/.test(path);
  if (method === "POST" && /^product\/tickets\/[A-Za-z0-9_-]+\/messages$/.test(path)) return true;
  return false;
}
