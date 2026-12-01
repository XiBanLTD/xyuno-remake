// @vitest-environment jsdom
// Historical browser-storage prototype only; current routes are covered by ui.test.tsx.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MockProvider } from "@/mock/store";
import { modules } from "@/mock/schema";

let root: Root, host: HTMLDivElement;
beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
  });
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    PointerEvent: MouseEvent,
  });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

test.each(modules.filter((m) => m.fields || m.create || m.actions))(
  "$title dialog uses upstream inputs and shared footer",
  async (module) => {
    if (module.id === "cdk") return;
    const { RecordDialog } = await import("@/features/record-dialog");
    const { seed } = await import("@/mock/data");
    const row = seed()[module.id]?.[0];
    const action = module.fields ? "编辑" : module.create || module.actions![0];
    await act(async () =>
      root.render(
        <MockProvider>
          <RecordDialog
            module={module}
            row={module.create && !module.fields ? undefined : row}
            action={action}
            onClose={() => {}}
          />
        </MockProvider>,
      ),
    );
    expect(document.querySelector("[data-slot=dialog-content]")).toBeTruthy();
    expect(
      document.querySelector("[data-slot=dialog-footer]")?.textContent,
    ).toContain("取消");
    for (const element of document.querySelectorAll(
      "input:not([type=hidden]),textarea",
    ))
      expect(["input", "textarea"]).toContain(
        element.getAttribute("data-slot"),
      );
    expect(document.querySelector("select:not([aria-hidden=true])")).toBeNull();
    expect(
      document.querySelector("[data-slot=dialog-footer] button[type=submit]"),
    ).toBeTruthy();
  },
);

test("existing local records retain changes while tenant branding migrates", async () => {
  const { seed } = await import("@/mock/data");
  const { useMock } = await import("@/mock/store");
  const previous = seed();
  previous.accounts[0] = {
    ...previous.accounts[0],
    tenant: "\u5fc3宇宙",
    status: "已停用",
    xhs: "saved-account",
  };
  localStorage.setItem("xyuno-business-demo-v1", JSON.stringify(previous));
  function ReadAccount() {
    const { db } = useMock();
    return <p>{JSON.stringify(db.accounts[0])}</p>;
  }
  await act(async () =>
    root.render(
      <MockProvider>
        <ReadAccount />
      </MockProvider>,
    ),
  );
  expect(host.textContent).toContain("芯宇宙");
  expect(host.textContent).not.toContain("\u5fc3宇宙");
  expect(host.textContent).toContain("已停用");
  expect(host.textContent).toContain("saved-account");
});
