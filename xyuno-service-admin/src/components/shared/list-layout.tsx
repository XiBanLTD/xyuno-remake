import { ListToolbarLayout } from "@xinyuzhou/admin-ui";
import type { ReactNode } from "react";

export function ListToolbar({ children, refresh, editor }: { children: ReactNode; refresh?: ReactNode; editor?: ReactNode }) {
  return <ListToolbarLayout label="列表工具栏" role="group" controls={(refresh || editor) && <>{refresh}{editor}</>}>
    {children}
  </ListToolbarLayout>;
}
