import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { AdminClient, ApiError, type Bootstrap } from "./client";

export const legacyAuth = import.meta.env.VITE_ADMIN_AUTH_MODE === "legacy";
export const authPublic = new AdminClient("/platform-api", "");
export type Credentials =
  | { token: string }
  | { username: string; password: string };

type Session = {
  bootstrap: Bootstrap | null;
  platform: AdminClient | null;
  control: AdminClient | null;
  preview: boolean;
  pendingAdmission: boolean;
  retryAdmission: () => Promise<void>;
  login: (credentials: Credentials) => Promise<void>;
  logout: () => Promise<void>;
  startPreview: () => void;
};
const Context = createContext<Session>(null!);

export function SessionProvider({ children, onAuthenticated }: { children: ReactNode; onAuthenticated?: () => Promise<void> }) {
  const [active, setActive] = useState<{
    token: string;
    bootstrap: Bootstrap;
    expiresAt: number | null;
  } | null>(null);
  const [pending, setPending] = useState<{
    token: string;
    expiresAt: number | null;
  } | null>(null);
  const [preview, setPreview] = useState(false);
  const clear = useCallback(() => {
    setActive(null);
    setPending(null);
    setPreview(false);
  }, []);
  const clients = useMemo(() => {
    if (!active) return { platform: null, control: null };
    const expired = () =>
      setActive((current) => (current === active ? null : current));
    return {
      platform: new AdminClient("/platform-api", active.token, expired),
      control: new AdminClient("/control-api", active.token),
    };
  }, [active]);
  useEffect(() => {
    if (!active?.expiresAt) return;
    const timer = window.setTimeout(
      clear,
      Math.max(0, active.expiresAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [active, clear]);

  async function login(credentials: Credentials) {
    let token: string;
    let expiresAt: number | null = null;
    if (legacyAuth && "token" in credentials) token = credentials.token;
    else {
      const method = "token" in credentials ? "token" : "password";
      const issued = await authPublic.request<{
        session_token: string;
        expires_at: string;
      }>("/admin-auth/login/" + method, credentials);
      token = issued.session_token;
      expiresAt = Date.parse(issued.expires_at);
      if (!token || !Number.isFinite(expiresAt))
        throw new Error("认证服务返回的会话无效。");
    }
    const candidate = { token, expiresAt };
    setPending(candidate);
    await admit(candidate);
  }
  async function admit({
    token,
    expiresAt,
  }: {
    token: string;
    expiresAt: number | null;
  }) {
    const client = new AdminClient("/platform-api", token, () =>
      setPending(null),
    );
    if (!legacyAuth) await client.request("/admin-auth/me");
    const bootstrap = await client.request<Bootstrap>("/bootstrap");
    if (!["superadmin", "dealer"].includes(bootstrap.principal?.role))
      throw new ApiError("当前管理身份无权访问服务控制台。", 403);
    await onAuthenticated?.();
    setActive({ token, bootstrap, expiresAt });
    setPending(null);
    setPreview(false);
  }
  async function logout() {
    const client =
      clients.platform ??
      (pending ? new AdminClient("/platform-api", pending.token) : null);
    if (!legacyAuth && client) await client.request("/admin-auth/logout", {});
    clear();
  }
  return (
    <Context
      value={{
        bootstrap: active?.bootstrap ?? null,
        ...clients,
        preview,
        pendingAdmission: !!pending,
        retryAdmission: async () => {
          if (pending) await admit(pending);
        },
        login,
        logout,
        startPreview: () => setPreview(true),
      }}
    >
      {children}
    </Context>
  );
}
export const useSession = () => useContext(Context);
