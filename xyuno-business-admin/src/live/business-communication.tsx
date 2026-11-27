import { useMemo } from "react";
import { Manager } from "@xinyuzhou/admin-ui/communication";
import { AdminClient } from "@xinyuzhou/admin-ui/communication/client";
import { createPromptClient } from "./prompts/api";
import { useAdmin } from "./session";
import { demoMode } from "@/demo/mode";
import { ListToolbar } from "./list-toolbar";
import { Button } from "@/components/ui/button";

export function canManageConnections(profile: {role?: unknown; id?: unknown}, token: string) {
  return !demoMode && profile.role === "superadmin" && typeof profile.id === "string" && !!profile.id && !!token;
}

export function BusinessCommunication() {
  const { token, profile, logout } = useAdmin();
  const modelClient = useMemo(()=>createPromptClient(token),[token]);
  const client = useMemo(() => new AdminClient("/api", token, () =>
    window.dispatchEvent(new CustomEvent("business-admin-unauthorized", { detail: token }))), [token]);
  if (!canManageConnections(profile, token) || typeof profile.id !== "string") {
    const legacy = import.meta.env.VITE_ADMIN_AUTH_MODE === "legacy";
    return <section className="grid justify-items-start gap-4">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">服务间通信</h1>
        <p className="text-sm text-muted-foreground">配置业务服务与资源服务之间的连接、测试和启用版本。</p>
      </header>
      <div role="status" className="grid justify-items-start gap-3 rounded-lg border bg-card p-5 text-sm">
        <p>服务间通信需要平台超级管理员使用管理会话登录。</p>
        <p className="text-muted-foreground">{demoMode
          ? "当前为本机演示模式。请在业务管理台的正式管理会话中查看和配置服务连接。"
          : legacy
            ? "当前为旧版共享 Token 模式，无法确认个人管理身份。请切换为管理会话模式后，使用平台超级管理员账号登录。"
            : !token
              ? "当前尚未登录。请登录管理台后，重新打开“系统配置 → 服务间通信”。"
              : "当前账号没有服务连接管理权限，请切换平台超级管理员账号。"}</p>
        {!demoMode && !legacy && (token
          ? <Button variant="outline" onClick={logout}>退出并切换账号</Button>
          : <Button onClick={() => window.location.reload()}>刷新并登录</Button>)}
      </div>
    </section>;
  }
  return <Manager key={profile.id} actor={profile.id} client={client} modelClient={modelClient} app="business"
    renderToolbar={props => <ListToolbar embedded {...props} />} />;
}
