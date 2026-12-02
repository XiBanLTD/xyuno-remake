import { useEffect, useState, useSyncExternalStore } from "react";
import { useAdmin } from "./auth/session";
import { useResourceRead } from "./infra/resource";
import type { Row } from "./infra/api";
import { auditDemoRead } from "./security-audit-demo";
const key = "xyuno:audit-demo";
function initialDemo() {
  if (typeof window === "undefined") return false;
  const query = new URL(window.location.href).searchParams.get("audit_demo");
  if (query === "1") { sessionStorage.setItem(key, "1"); return true; }
  if (query === "0") { sessionStorage.setItem(key, "0"); return false; }
  const stored = sessionStorage.getItem(key);
  if (stored === "1" || stored === "0") return stored === "1";
  return import.meta.env.VITE_LOCAL_AUDIT_FIXTURES === "1";
}
let enabled = initialDemo();
const listeners = new Set<() => void>();
export const useAuditDemo = () => useSyncExternalStore(callback => { listeners.add(callback); return () => { listeners.delete(callback); }; }, () => enabled, () => false);
export function setAuditDemo(value: boolean) {
  enabled = value;
  sessionStorage.setItem(key, value ? "1" : "0");
  const url = new URL(window.location.href); if (value) url.searchParams.set("audit_demo", "1"); else url.searchParams.delete("audit_demo");
  window.history.replaceState(window.history.state, "", url);
  for (const callback of listeners) callback();
}
export function useAuditData(path: string, settings = false) {
  const demo = useAuditDemo();
  const { target } = useAdmin();
  const synthetic = demo;
  const real = useResourceRead(!synthetic && target.version === "v1" ? "product/security-audit" + path : "");
  const [source, setSource] = useState(demo);
  if (source !== demo) { setSource(demo); if (!demo) real.refresh(); }
  const [refreshIndex, setRefreshIndex] = useState(0);
  const [result, setResult] = useState<{ path: string; data?: Row; error?: string }>();
  useEffect(() => {
    if (!synthetic || settings) { setResult(undefined); return; }
    try { setResult({ path, data: auditDemoRead(path) }); }
    catch (error) { setResult({ path, error: (error as Error).message }); }
  }, [synthetic, settings, path, refreshIndex]);
  if (target.version !== "v1") return { ...real, data: undefined, error: "此功能仅在 v1 管理环境提供。" };
  if (!synthetic) return { ...real, data: real.loading ? undefined : real.data };
  if (settings) return { data: undefined, error: undefined, code: undefined, loading: false, refresh: () => {}, replace: () => {} };
  const current = result?.path === path ? result : undefined;
  return { data: current?.data, error: current?.error, code: undefined, loading: !current, refresh: () => setRefreshIndex(value => value + 1), replace: () => {} };
}
