import { useCallback, useEffect, useRef, useState } from "react";
import { accountsRequest } from "../accounts/admin-accounts-api";
import { adminRequest, object, rows, str, type Row } from "../../infra/api";
import { useAdmin } from "../../auth/session";
import { getActiveTarget } from "../../infra/target";
export interface Member { id: string; label: string; username: string; role: string; tenant: string; disabled: boolean }
const limit = 6;
const roleNames: Record<string, string> = { superadmin: "超级管理员", dealer: "经销商", admin: "审核员" };
export const roleName = (role: string) => roleNames[role] ?? (role || "管理员");
function member(id: string, row: Row): Member {
  const username = str(row.username) || id, name = str(row.name);
  return { id, username, label: name && name !== username ? name : username, role: str(row.role),
    tenant: str(row.tenant_id) || (str(row.role) === "dealer" ? id : ""), disabled: row.disabled === true };
}
/**
 * Resolves admin IDs to names through the existing admin directory, six at a time. The page is keyed by the session
 * token, so this cache is dropped on logout or identity change. A failed lookup only costs the name, never the numbers.
 */
export function useAdminDirectory(ids: string[]) {
  const { token } = useAdmin();
  const [known, setKnown] = useState<Map<string, Member>>(() => new Map());
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const [attempt, setAttempt] = useState(0);
  const requested = useRef(new Set<string>());
  const resolved = useRef(new Set<string>());
  const key = ids.join("\n");
  useEffect(() => {
    const queue = ids.filter(id => !requested.current.has(id));
    if (!queue.length) return;
    const mine = [...queue];
    mine.forEach(id => requested.current.add(id));
    const controller = new AbortController();
    const legacyDirectory = getActiveTarget().version === "v0"
      ? adminRequest(token, "product/reviewers/directory").then(result => new Map(rows(result.items).map(row => [str(row.id), row])))
      : undefined;
    async function worker() {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        try {
          const row = legacyDirectory
            ? (await legacyDirectory).get(id)
            : object(await accountsRequest(token, "/" + encodeURIComponent(id), undefined, controller.signal));
          if (!row) throw new Error("人员不在旧管理目录的可见范围内。");
          if (controller.signal.aborted) return;
          resolved.current.add(id);
          setKnown(previous => new Map(previous).set(id, member(id, row)));
        } catch {
          if (controller.signal.aborted) return;
          requested.current.delete(id);
          setFailed(previous => new Set(previous).add(id));
        }
      }
    }
    void Promise.all(Array.from({ length: Math.min(limit, queue.length) }, worker));
    return () => {
      controller.abort();
      for (const id of mine) if (!resolved.current.has(id)) requested.current.delete(id);
    };
    // `key` stands for the ids list; `attempt` re-runs lookups the user asked to retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, token, attempt]);
  const retry = useCallback(() => { setFailed(new Set()); setAttempt(n => n + 1); }, []);
  return { known, failed: failed.size > 0, retry, label: (id: string) => known.get(id)?.label ?? id };
}
