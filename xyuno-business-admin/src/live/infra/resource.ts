import { ReadSnapshots, readSnapshotGeneration } from "@xinyuzhou/admin-ui";
import { getActiveTarget, getTargetEpoch } from "./target";
import { useCallback, useEffect, useState } from "react";
import { adminRequest, type Row } from "./api";
import { useAdmin } from "../auth/session";

const snapshots = new ReadSnapshots<Row>();

export function useResourceRead(path: string, snapshot = false) {
  const { token } = useAdmin();
  const snapshotKey = JSON.stringify([getActiveTarget().id, getTargetEpoch(), token, path]);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion(n => n + 1), []);
  const [result, setResult] = useState<{
    snapshotKey: string;
    path: string;
    token: string;
    version: number;
    data?: Row;
    error?: string;
    code?: string;
  }>();
  useEffect(() => {
    if (!path) return;
    setResult(previous => previous?.snapshotKey === snapshotKey
      ? { ...previous, version: -1, error: undefined, code: undefined } : undefined);
    let active = true;
    const started = readSnapshotGeneration();
    adminRequest(token, path)
      .then((data) => {
        if (active) {
          if (snapshot || Array.isArray(data.items)) snapshots.set(snapshotKey, data, started);
          setResult({ snapshotKey, path, token, version, data });
        }
      })
      .catch((error) => {
        if (active) snapshots.delete(snapshotKey);
        if (active) setResult(previous => ({
          snapshotKey, path, token, version, error: error.message, code: error.code,
          data: previous?.snapshotKey === snapshotKey &&
            (!error.status || error.status >= 500 || error.status === 429) ? previous.data : undefined,
        }));
      });
    return () => {
      active = false;
    };
  }, [path, token, version, snapshotKey, snapshot]);
  const current =
    result?.snapshotKey === snapshotKey ? result : undefined;
  return {
    replace: (data: Row) => setResult({ snapshotKey, path, token, version, data }),
    data: current?.data ?? (current?.error ? undefined : snapshots.get(snapshotKey)),
    error: current?.version === version ? current.error : undefined,
    code: current?.version === version ? current.code : undefined,
    loading: !!path && current?.version !== version,
    refresh,
  };
}
