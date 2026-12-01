import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { reportRequestError } from "@xinyuzhou/admin-ui/admin";
import type { Row } from "../../infra/api";
import { readOperationPage } from "./list-api";

export function useOperationList({ token, module, listPath, legacy, version, numbered, accountPage, accountId, onReload }: {
  token: string; module: string; listPath: string; legacy: boolean; version: number;
  numbered: boolean; accountPage: number; accountId?: string; onReload: () => void;
}) {
  const navigate = useNavigate();
  const [data, setData] = useState<Row>({});
  const [items, setItems] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const epoch = useRef(0);
  useEffect(() => {
    setData({});
    setItems([]);
  }, [token, listPath]);
  useEffect(() => {
    const n = ++epoch.current;
    onReload();
    setError("");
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
          setData(result);
          setItems(records);
        }
      })
      .catch((e) => {
        if (n !== epoch.current) return;
        if (e.status === 401 || e.status === 403) { setData({}); setItems([]); }
        setError(e.message);
        if (module === "registration-invites") reportRequestError(e, toast.error);
      })
      .finally(() => {
        if (n === epoch.current) setBusy(false);
      });
    return () => {
      epoch.current++;
    };
  }, [token, listPath, module, version]);
  return { data, setData, items, setItems, busy, setBusy, error, setError, epoch };
}
