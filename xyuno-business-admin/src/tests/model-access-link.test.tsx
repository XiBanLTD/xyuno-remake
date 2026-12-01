// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ModelAccessLink } from "../live/domains/billing/model-access-link";

it("模型接入仅向独立服务端传递模型 ID", async () => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true});
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const visit = vi.spyOn(window, "open").mockImplementation(() => null);
  function setAddress(url: string) {
    const input = document.querySelector<HTMLInputElement>('input[type="url"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, url);
    input.dispatchEvent(new Event("input", {bubbles:true}));
  }
  try {
    await act(async () => root.render(<ModelAccessLink model="vendor-chat/v1" />));
    await act(async () => host.querySelector("button")!.click());
    const submit = () => document.querySelector("form")!.dispatchEvent(new Event("submit", {bubbles:true,cancelable:true}));
    await act(async () => setAddress(window.location.origin));
    await act(async () => { submit(); });
    expect(visit).not.toHaveBeenCalled();
    await act(async () => setAddress("https://control.example.org/?foo=ignored"));
    await act(async () => { submit(); });
    expect(visit).toHaveBeenCalledWith("https://control.example.org/models?q=vendor-chat%2Fv1","_blank","noopener,noreferrer");
  } finally {
    visit.mockRestore();
    await act(async () => root.unmount());
    host.remove();
    sessionStorage.clear();
  }
});
