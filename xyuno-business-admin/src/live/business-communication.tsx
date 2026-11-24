import { useMemo } from "react";
import { Manager } from "@xinyuzhou/admin-ui/communication";
import { AdminClient } from "@xinyuzhou/admin-ui/communication/client";
import { useAdmin } from "./session";
import { demoMode } from "@/demo/mode";

export function canManageConnections(profile: {role?: unknown; id?: unknown}, token: string) {
  return !demoMode && profile.role === "superadmin" && typeof profile.id === "string" && !!profile.id && !!token;
}

export function BusinessCommunication() {
  const { token, profile } = useAdmin();
  const client = useMemo(() => new AdminClient("/api", token, () =>
    window.dispatchEvent(new CustomEvent("business-admin-unauthorized", { detail: token }))), [token]);
  if (!canManageConnections(profile, token) || typeof profile.id !== "string")
    return <p>服务间通信需要平台超级管理员使用管理会话登录。</p>;
  return <Manager key={profile.id} actor={profile.id} client={client} />;
}
