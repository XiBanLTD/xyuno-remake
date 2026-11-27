import { useSyncExternalStore } from "react";

export type AdminTarget = Readonly<{ id: string; version: "v0" | "v1"; label: string; configured: boolean; productBase: string; authBase: string; readOnly: boolean }>;
const config = import.meta.env;
export const adminTargets: readonly AdminTarget[] = [
  { id: config.VITE_BUSINESS_V0_TARGET_ID || "local-xyuno-v0", version: "v0", label: "v0 · xyuno", configured: config.VITE_BUSINESS_V0_CONFIGURED === "1" && config.VITE_BUSINESS_DEMO !== "1", productBase: "/business-targets/v0/", authBase: "/business-targets/v0/auth/", readOnly: false },
  { id: config.VITE_BUSINESS_V1_TARGET_ID || "local-remake-v1", version: "v1", label: "v1 · remake", configured: true, productBase: "/admin/v1/", authBase: "/api/admin-auth/", readOnly: false },
];
const preference = "xyuno:business:target";
function initialTarget() {
  // A target preference belongs to this tab; other tabs keep their own lifecycle.
  try { return adminTargets.find(target => target.id === sessionStorage.getItem(preference)) ?? adminTargets[1]; }
  catch { return adminTargets[1]; }
}
let active = initialTarget();
let epoch = 0;
const listeners = new Set<() => void>();
const reads = new Set<AbortController>();
export const getActiveTarget = () => active;
export const getTargetEpoch = () => epoch;
export const useAdminTarget = () => useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, getActiveTarget);
export function invalidateTargetRequests() {
  epoch++;
  for (const request of reads) request.abort();
  reads.clear();
}
export function selectAdminTarget(target: AdminTarget) {
  invalidateTargetRequests();
  active = target;
  try { sessionStorage.setItem(preference, target.id); } catch { /* Preference storage is optional. */ }
  for (const listener of listeners) listener();
}
export function beginTargetRead() {
  const controller = new AbortController();
  reads.add(controller);
  return { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]), done: () => reads.delete(controller) };
}
