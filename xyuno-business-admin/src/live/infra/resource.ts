import { useCallback, useEffect, useState } from "react";
import { adminRequest, type Row } from "./api";
import { useAdmin } from "../auth/session";

export function useResourceRead(path: string) {
  const { token } = useAdmin();
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion(n => n + 1), []);
  const [result, setResult] = useState<{
    path: string;
    token: string;
    version: number;
    data?: Row;
    error?: string;
    code?: string;
  }>();
  useEffect(() => {
    if (!path) return;
    let active = true;
    adminRequest(token, path)
      .then((data) => {
        if (active) setResult({ path, token, version, data });
      })
      .catch((error) => {
        if (active) setResult(previous => ({
          path, token, version, error: error.message, code: error.code,
          data: previous?.path === path && previous.token === token &&
            (!error.status || error.status >= 500 || error.status === 429) ? previous.data : undefined,
        }));
      });
    return () => {
      active = false;
    };
  }, [path, token, version]);
  const current =
    result?.path === path && result.token === token ? result : undefined;
  return {
    replace: (data: Row) => setResult({ path, token, version, data }),
    data: current?.data,
    error: current?.version === version ? current.error : undefined,
    code: current?.version === version ? current.code : undefined,
    loading: !!path && current?.version !== version,
    refresh,
  };
}
