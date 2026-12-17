// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { DashboardSettings } from "@/live/domains/analytics/dashboard-settings";
const state = vi.hoisted(() => ({ version: "v1", request: vi.fn() }));
vi.mock("@/live/auth/session", () => ({
  useAdmin: () => ({ token: "test", target: { version: state.version } }),
}));
vi.mock("@/live/infra/api", async (original) => ({
  ...(await original<object>()),
  adminRequest: state.request,
}));

test.each(["v1", "v0"])(
  "settings %s retains interval revision and lock lifecycle",
  async (version) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    state.version = version;
    let resolve!: (value: object) => void;
    state.request
      .mockReset()
      .mockResolvedValueOnce({
        interval_minutes: 5,
        revision: 2,
        can_edit: true,
      })
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      );
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host),
      lock = vi.fn();
    try {
      await act(async () => root.render(<DashboardSettings lock={lock} />));
      expect(!!host.querySelector(".admin-form-field")).toBe(version === "v1");
      const select = host.querySelector<HTMLSelectElement>(
        'select[data-slot="select-native"]',
      )!;
      if (version === "v1")
        expect(host.querySelector("label")?.htmlFor).toBe(
          host.querySelector('[role="combobox"]')?.id,
        );
      await act(async () => {
        select.value = "15";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(state.request.mock.calls[1]).toEqual([
        "test",
        "product/dashboard/settings",
        "PATCH",
        { interval_minutes: 15, revision: 2 },
      ]);
      expect(lock).toHaveBeenLastCalledWith(true);
      expect(host.textContent).toContain("正在保存");
      await act(async () => resolve({ interval_minutes: 15, revision: 3 }));
      expect(lock).toHaveBeenLastCalledWith(false);
      expect(host.textContent).not.toContain("正在保存");
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  },
);
