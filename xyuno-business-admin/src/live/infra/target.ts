import { useSyncExternalStore } from "react";
import { readReleaseTarget } from "./release-target";
import { v1ApiPrefix } from "./proxy-routes";

export type AdminTarget = Readonly<{ id: string; version: "v0" | "v1"; label: string; configured: boolean; productBase: string; authBase: string; readOnly: boolean }>;
const config = import.meta.env;
const release = readReleaseTarget(config);
/** Same-origin API bases. Business code passes paths relative to one of these. */
const legacyTargetBase = "/business-targets/v0";
/** v1 browser prefix; the dev proxy and Nginx map it to the unchanged backend paths (see proxy-routes). */
export const controlPlaneBase = v1ApiPrefix;
export const adminUsersBase = `${controlPlaneBase}/admin-users`;
const targets: readonly AdminTarget[] = [
  { id: config.VITE_BUSINESS_V0_TARGET_ID || "local-xyuno-v0", version: "v0", label: "v0 · xyuno", configured: config.VITE_BUSINESS_V0_CONFIGURED === "1", productBase: `${legacyTargetBase}/`, authBase: `${legacyTargetBase}/auth/`, readOnly: false },
  { id: config.VITE_BUSINESS_V1_TARGET_ID || "local-remake-v1", version: "v1", label: "v1 · remake", configured: true, productBase: `${v1ApiPrefix}/`, authBase: `${v1ApiPrefix}/admin-auth/`, readOnly: false },
];
export const adminTargets: readonly AdminTarget[] = release
  ? targets.filter(target => target.version === release.version).map(target => ({ ...target, id: release.id, configured: true }))
  : targets;
export const defaultAdminTarget = adminTargets[release ? 0 : 1];
const preference = "xyuno:business:target" + (release ? ":" + release.id : "");
function initialTarget() {
  // A target preference belongs to this tab; other tabs keep their own lifecycle.
  try { return adminTargets.find(target => target.id === sessionStorage.getItem(preference)) ?? defaultAdminTarget; }
  catch { return defaultAdminTarget; }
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
  if (release && !adminTargets.includes(target)) throw new Error("当前发行入口不允许切换管理目标。");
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
