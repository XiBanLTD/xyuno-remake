import { useCallback, useRef } from "react";
import { toast } from "sonner";
import { reportRequestError } from "@xinyuzhou/admin-ui/admin";

export function useCommunicationNotices() {
  const last = useRef(new Map<string,string>());
  const notify = useCallback((operation: string, error: unknown, scope = operation) => {
    reportRequestError(typeof error === "string" ? new Error(error) : error, message => {
      if (last.current.get(scope) === message) return;
      last.current.set(scope,message);
      toast.error(`${operation}失败`,{description:message,id:`communication:${scope}`});
    });
  },[]);
  const recovered = useCallback((scope: string) => {last.current.delete(scope);},[]);
  return {notify,recovered};
}
