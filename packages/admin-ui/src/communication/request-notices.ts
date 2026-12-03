import { useCallback, useEffect, useId, useRef } from "react";
import { toast } from "sonner";
import { reportRequestError } from "@xinyuzhou/admin-ui/admin";

export function useCommunicationNotices() {
  const owner = useId();
  const mounted = useRef(false);
  const ids = useRef(new Set<string>());
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => { if (!mounted.current) for (const id of ids.current) toast.dismiss(id); });
    };
  }, []);
  const last = useRef(new Map<string,string>());
  const notify = useCallback((operation: string, error: unknown, scope = operation) => {
    reportRequestError(typeof error === "string" ? new Error(error) : error, message => {
      if (last.current.get(scope) === message) return;
      last.current.set(scope,message);
      const id = `communication:${owner}:${scope}`;
      ids.current.add(id);
      toast.error(`${operation}失败`,{description:message,id});
    });
  },[owner]);
  const recovered = useCallback((scope: string) => {last.current.delete(scope); toast.dismiss(`communication:${owner}:${scope}`);},[owner]);
  return {notify,recovered};
}
