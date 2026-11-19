import type { ReactNode } from "react";
import { ListPageHeader } from "./list-layout";

export function AccountHeader({ tabs, actions, administrators }: { tabs?: ReactNode; actions: ReactNode; administrators?: boolean }) {
  return <ListPageHeader title="账号管理"
    description={administrators ? "管理管理员账号、登录方式与访问范围" : "管理客户账号、访问状态与内测资格"}
    actions={actions} tabs={tabs} />;
}
