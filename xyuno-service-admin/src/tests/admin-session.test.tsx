// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionProvider, useSession } from "../api/session";

let root: Root;
let host: HTMLElement;
let session: ReturnType<typeof useSession>;
function Probe() {
  session = useSession();
  return null;
}
beforeEach(async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const result = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status });
it("exchanges a password, admits through platform bootstrap and revokes the issued bearer", async () => {
  const principal = { id: "d", name: "Dealer", role: "dealer" };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      result({
        session_token: "ams-test",
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      }),
    )
    .mockResolvedValueOnce(result({ principal }))
    .mockResolvedValueOnce(result({ principal }))
    .mockResolvedValueOnce(result({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  await act(async () =>
    session.login({ username: "dealer", password: " password " }),
  );
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "/platform-api/admin-auth/login/password",
    "/platform-api/admin-auth/me",
    "/platform-api/bootstrap",
  ]);
  expect(fetch.mock.calls[0][1].headers.Authorization).toBeUndefined();
  expect(JSON.parse(fetch.mock.calls[0][1].body).password).toBe(" password ");
  expect(fetch.mock.calls[2][1].headers.Authorization).toBe("Bearer ams-test");
  expect(session.bootstrap?.principal.id).toBe("d");
  await act(async () => session.logout());
  expect(fetch.mock.calls[3][0]).toBe("/platform-api/admin-auth/logout");
  expect(session.platform).toBeNull();
});
it("does not activate an account that fails platform admission", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        result({
          session_token: "ams-test",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        }),
      )
      .mockResolvedValueOnce(result({ principal: { id: "d" } }))
      .mockResolvedValueOnce(result({ error: { message: "拒绝访问" } }, 403)),
  );
  await act(async () => {
    await expect(session.login({ token: "test-secret" })).rejects.toMatchObject(
      { status: 403 },
    );
  });
  expect(session.pendingAdmission).toBe(true);
  expect(session.bootstrap).toBeNull();
});
