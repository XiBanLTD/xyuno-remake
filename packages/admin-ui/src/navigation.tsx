import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useBlocker, useRouter } from "@tanstack/react-router";

export function RouteAccess({ allowed, fallback, children }: {
  allowed: boolean;
  fallback?: ReactNode;
  children: ReactNode;
}) {
  return allowed ? children : fallback ?? <p role="alert">当前管理身份无权访问此页面。</p>;
}

type Confirmation = (props: {
  open: boolean;
  cancel: () => void;
  discard: () => void;
}) => ReactNode;

type LeaveOptions = {
  dirty: boolean;
  busy: boolean;
  completed?: RefObject<boolean>;
};

function RouteLeaveGuard({ dirty, busy, completed, confirm }: LeaveOptions & { confirm: Confirmation }) {
  const shouldBlock = () => !completed?.current && (busy || dirty);
  const blocker = useBlocker({ shouldBlockFn: shouldBlock, enableBeforeUnload: shouldBlock, withResolver: true, disabled: !busy && !dirty });
  useEffect(() => {
    if (blocker.status !== "blocked") return;
    if (busy) blocker.reset();
    else if (!dirty) blocker.proceed();
  }, [busy, dirty, blocker]);
  useEffect(() => {
    if (blocker.status === "blocked") return blocker.reset;
  }, [blocker]);
  if (!dirty || busy || blocker.status !== "blocked") return null;
  return confirm({ open: true, cancel: blocker.reset, discard: blocker.proceed });
}

export function useAdminCloseGuard(onClose: () => void, options: LeaveOptions, renderConfirmation: Confirmation) {
  const { dirty, busy } = options;
  const router = useRouter({ warn: false });
  const [confirm, setConfirm] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  function requestClose() {
    if (busy) return;
    if (dirty) setConfirm(true);
    else onClose();
  }
  function preventWhileLocked(event: Event) {
    if (busy || confirm) event.preventDefault();
  }
  const contentProps = {
    onOpenAutoFocus: () => {
      opener.current = document.activeElement as HTMLElement | null;
      setConfirm(false);
    },
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      opener.current?.focus();
    },
    onEscapeKeyDown: preventWhileLocked,
    onPointerDownOutside: preventWhileLocked,
  };
  const confirmation = <>
    {renderConfirmation({ open: confirm, cancel: () => setConfirm(false), discard: () => {
      if (!busy) { setConfirm(false); onClose(); }
    } })}
    {router && <RouteLeaveGuard {...options} confirm={renderConfirmation} />}
  </>;
  return { requestClose, contentProps, confirmation };
}
