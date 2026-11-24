import { AdminToaster as SharedToaster } from "@xinyuzhou/admin-ui/admin";
import { useTheme } from "@/context/theme-provider";

export function AdminToaster() {
  return <SharedToaster theme={useTheme().resolvedTheme} />;
}
