import { ReadSnapshots, readSnapshotGeneration } from "@xinyuzhou/admin-ui";
import { getActiveTarget, getTargetEpoch } from "../../infra/target";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { reportRequestError } from "@xinyuzhou/admin-ui/admin";
import type { Row } from "../../infra/api";
import { readOperationPage } from "./list-api";

const snapshots = new ReadSnapshots<{ data: Row; records: Row[] }>();

export function useOperationList({ token, module, listPath, legacy, version, numbered, accountPage, accountId, onReload }: {
  token: string; module: string; listPath: string; legacy: boolean; version: number;
  numbered: boolean; accountPage: number; accountId?: string; onReload: () => void;
}) {
  const navigate = useNavigate();
  const snapshotKey = JSON.stringify([getActiveTarget().id, getTargetEpoch(), token, module, listPath]);
  const [data, setData] = useState<Row>(() => snapshots.get(snapshotKey)?.data ?? {});
  const [items, setItems] = useState<Row[]>(() => snapshots.get(snapshotKey)?.records ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [denied, setDenied] = useState(false);
  const epoch = useRef(0);
  const [dataKey, setDataKey] = useState(snapshotKey);
  useEffect(() => {
    const snapshot = snapshots.get(snapshotKey);
    setDataKey(snapshotKey);
    setData(snapshot?.data ?? {});
    setItems(snapshot?.records ?? []);
  }, [token, listPath, snapshotKey]);
  useEffect(() => {
    const n = ++epoch.current;
    const started = readSnapshotGeneration();
    onReload();
    setError("");
    setDenied(false);
    if (module === "billing" && !accountId) return;
    setBusy(true);
    void readOperationPage(token, module, listPath, legacy)
      .then(({data: result, records}) => {
        if (n === epoch.current) {
          const actualPage = result.page;
          if (numbered && typeof actualPage === "number" && actualPage !== accountPage) {
            void navigate({to:".",replace:true,search:prev=>({...prev,page:actualPage===1 ? undefined : actualPage})});
            return;
          }
          if (module !== "billing" && module !== "cdk") snapshots.set(snapshotKey, {data: result, records}, started);
          setData(result);
          setItems(records);
        }
      })
      .catch((e) => {
        if (n !== epoch.current) return;
        snapshots.delete(snapshotKey);
        if (e.status === 401 || e.status === 403) { setData({}); setItems([]); }
        setDenied(e.status === 403);
        setError(e.message);
        if (module === "registration-invites") reportRequestError(e, toast.error);
      })
      .finally(() => {
        if (n === epoch.current) setBusy(false);
      });
    return () => {
      epoch.current++;
    };
  }, [token, listPath, module, version, snapshotKey]);
  const displayed = dataKey === snapshotKey ? { data, records: items } : snapshots.get(snapshotKey);
  return { data: displayed?.data ?? {}, setData, items: displayed?.records ?? [], setItems, busy, setBusy, error, setError, denied, epoch };
}
