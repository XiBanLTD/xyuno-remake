import { Toaster, type ToasterProps } from "sonner";

export function AdminToaster({ theme, richColors }: Pick<ToasterProps, "theme" | "richColors">) {
  return <Toaster className="admin-toaster" position="bottom-right" closeButton theme={theme} richColors={richColors} />;
}
