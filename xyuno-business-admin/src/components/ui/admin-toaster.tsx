import { Toaster } from "sonner";
import { useTheme } from "@/context/theme-provider";

export function AdminToaster() {
  const { resolvedTheme } = useTheme();
  return <Toaster className="admin-toaster" theme={resolvedTheme} position="bottom-right" closeButton />;
}
