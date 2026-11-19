import { type ComponentProps, useEffect } from "react";
import { useBlocker, useRouter } from "@tanstack/react-router";
import { GuardedDialog } from "@/components/shared/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";

function NavigationGuard({ dirty, busy }: { dirty?: boolean; busy?: boolean }) {
  const blocker = useBlocker({
    shouldBlockFn: () => !!(busy || dirty), enableBeforeUnload: () => !!(busy || dirty), withResolver: true,
  });
  useEffect(() => {
    if (busy && blocker.status === "blocked") blocker.reset();
  }, [blocker, busy]);
  if (busy || blocker.status !== "blocked") return null;
  return <AlertDialog open><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>放弃未保存的修改？</AlertDialogTitle>
    <AlertDialogDescription>有未保存的修改，关闭后将放弃这些修改。</AlertDialogDescription></AlertDialogHeader>
    <AlertDialogFooter><AlertDialogCancel onClick={blocker.reset}>继续编辑</AlertDialogCancel>
      <AlertDialogAction onClick={blocker.proceed}>放弃修改</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>;
}
export function WorkflowDialog(props: ComponentProps<typeof GuardedDialog>) {
  const router = useRouter({ warn: false });
  return <><GuardedDialog {...props} />{router && <NavigationGuard dirty={props.dirty} busy={props.busy} />}</>;
}
