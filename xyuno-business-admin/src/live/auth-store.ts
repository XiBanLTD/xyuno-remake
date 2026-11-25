import { createStore } from "zustand/vanilla";
import { adminRequest, ApiError, object, str, type Row } from "./api";
import { authRequest, readSession, restoreSession } from "./admin-auth";

type Session = { token: string; expires?: number; demoSessionId?: string };
type Phase = "initial" | "restoring" | "guest" | "signing-in" | "checking" | "retry-restore" | "retry-access" | "active" | "signing-out" | "retry-logout";
type State = { entry: "restore" | "login"; phase: Phase; session?: Session; profile: Row; loginMethod: string; error: string; accessFailure?: "permission" | "service" };
export type LoginMode = "password" | "token" | "sms";

// A failed logout must still lock this tab after a refresh. This marker contains no credential.
const logoutMarker = "xyuno:business:logout-pending";
// Tabs share the cookie. A lock for an older session must not revoke a newly signed-in account.
async function logoutFingerprint(token: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function clearLogoutMarker() {
  try { window.sessionStorage.removeItem(logoutMarker); return ""; }
  catch { return "浏览器限制了存储访问，无法清理本标签页的退出标记。"; }
}

const empty = { entry: "restore" as const, session: undefined, profile: {}, loginMethod: "", error: "", accessFailure: undefined };

export function createAuthStore(legacy: boolean, onLogin?: () => void) {
  const store = createStore<State>(() => ({ ...empty, phase: legacy ? "guest" : "initial" }));
  const { getState, setState } = store;
  let generation = 0;

  function guest(error = "") {
    generation++;
    setState({ ...empty, phase: "guest", error });
  }

  function expire(token: string) {
    if (getState().session?.token === token) guest("会话已失效，请重新登录。");
  }

  async function admit(session: Session, attempt: number) {
    setState({ phase: "checking", session, error: "", accessFailure: undefined });
    try {
      const me = legacy ? {} : await authRequest("me", "GET", session.token);
      if (generation !== attempt) return;
      await adminRequest(session.token, "product/overview");
      if (generation !== attempt) return;
      if (session.expires && session.expires <= Date.now()) return expire(session.token);
      if (getState().entry === "login") onLogin?.();
      setState({ phase: "active", profile: { ...object(me.principal), ...object(me.profile) }, loginMethod: str(me.login_method) });
    } catch (e) {
      if (generation !== attempt) return;
      if (e instanceof ApiError && e.status === 401) return expire(session.token);
      const permissionDenied = e instanceof ApiError && e.status === 403;
      setState({ phase: "retry-access", accessFailure: permissionDenied ? "permission" : "service", error: permissionDenied ? "403 · 此账号没有运营管理权限。" : (e as Error).message });
    }
  }

  async function restore() {
    if (getState().phase !== "initial" && getState().phase !== "retry-restore") return;
    const attempt = ++generation;
    setState({ phase: "restoring", error: "" });
    try {
      const session = await restoreSession();
      if (generation !== attempt) return;
      if (!session) {
        return guest(clearLogoutMarker());
      }
      let pending: string | null;
      try { pending = window.sessionStorage.getItem(logoutMarker); }
      catch {
        setState({ phase: "retry-logout", session, error: "无法读取本标签页的退出状态，请退出后重新登录。" });
        return;
      }
      if (pending) {
        setState({ session });
        const fingerprint = await logoutFingerprint(session.demoSessionId ?? session.token);
        if (generation !== attempt) return;
        if (pending === fingerprint) {
          setState({ phase: "retry-logout", error: "退出结果尚未确认，请重试退出。" });
          return;
        }
        window.sessionStorage.removeItem(logoutMarker);
      }
      await admit(session, attempt);
    } catch (e) {
      if (generation === attempt) setState({ phase: "retry-restore", error: (e as Error).message });
    }
  }

  async function login(mode: LoginMode, credentials: Row) {
    if (getState().phase !== "guest") return;
    const attempt = ++generation;
    setState({ phase: "signing-in", entry: "login", error: "" });
    try {
      const session = legacy ? { token: str(credentials.token) } : readSession(await authRequest("login/" + mode, "POST", undefined, credentials));
      if (generation === attempt) await admit(session, attempt);
    } catch (e) {
      if (generation !== attempt) return;
      if (!legacy && e instanceof ApiError && e.uncertain) {
        setState({ phase: "retry-restore", error: "登录结果尚未确认，请核实当前会话。" });
      } else {
        guest((e as Error).message);
      }
    }
  }

  async function logout(token: string) {
    const { phase, session } = getState();
    if (session?.token !== token || !["active", "retry-access", "retry-logout"].includes(phase)) return;
    const attempt = ++generation;
    let markerSaved = false;
    setState({ phase: "signing-out", profile: {}, loginMethod: "", error: "" });
    try {
      if (!legacy) {
        try {
          const fingerprint = await logoutFingerprint(session.demoSessionId ?? token);
          if (generation !== attempt) return;
          window.sessionStorage.setItem(logoutMarker, fingerprint);
          markerSaved = true;
        } catch {
          // Still revoke the server session when the browser cannot remember the pending logout.
        }
        await authRequest("logout", "POST", token);
      }
    } catch (e) {
      if (generation !== attempt) return;
      if (!(e instanceof ApiError && e.status === 401)) {
        setState({ phase: "retry-logout", error: markerSaved ? "退出结果尚未确认，请重试退出。" : "退出结果尚未确认，浏览器无法保存退出状态，请在当前页面重试退出。" });
        return;
      }
    }
    if (generation !== attempt) return;
    guest(legacy ? "" : clearLogoutMarker());
  }

  function retry() {
    const { phase, session } = getState();
    if (phase === "retry-restore") return restore();
    if (phase === "retry-access" && session) return admit(session, ++generation);
  }

  function passwordSaved(token: string) {
    if (getState().session?.token === token) guest();
  }

  function setProfile(token: string, profile: Row) {
    if (getState().phase === "active" && getState().session?.token === token) setState({ profile });
  }

  return { store, restore, login, expire, logout, retry, passwordSaved, setProfile };
}
