import { Manager } from "@xinyuzhou/admin-ui/communication";
import { legacyAuth, useSession } from "@/api/session";
export { Manager };

export function CommunicationPage() {
  const { platform, bootstrap, preview } = useSession();
  if (
    legacyAuth ||
    preview ||
    !platform ||
    bootstrap?.principal.role !== "superadmin"
  )
    return <p>需要平台超级管理员使用管理会话登录。</p>;
  return (
    <Manager
      key={bootstrap.principal.id}
      client={platform}
      actor={bootstrap.principal.id}
    />
  );
}
