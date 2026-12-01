// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, test, vi } from "vitest";
import { WorkPreview } from "../live/domains/content/preview";
import { adminRequest } from "../live/infra/api";
import * as session from "../live/auth/session";
import { adminTargets } from "../live/infra/target";

vi.mock("../live/infra/api", async importOriginal => ({
  ...await importOriginal<typeof import("../live/infra/api")>(),
  adminRequest: vi.fn(async () => ({moderation_status: "approved", visibility: "public"})),
}));

beforeEach(() => {
  vi.stubEnv("VITE_CLIENT_APP_V1_URL", undefined);
  vi.stubEnv("VITE_CLIENT_APP_V0_URL", undefined);
});

test("公开预览链接保留作品类型和发布 ID，未发布的审核不跳转", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubEnv("VITE_CLIENT_APP_URL", "https://client.example/webapp2/");
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    for (const kind of ["character", "story"]) {
      const publicationId = "公开/a&b";
      await act(async () => root.render(<WorkPreview module="reviews" row={{
        id: "review-private", publication_id: publicationId, snapshot: {kind}
      }} />));
      const link = host.querySelector<HTMLAnchorElement>("a[target='_blank']")!;
      const url = new URL(link.href);
      expect(url.origin + url.pathname).toBe("https://client.example/webapp2/");
      const [page, query] = url.hash.slice(1).split("?");
      expect(page).toBe(kind === "story" ? "novelDetail" : "cardDetail");
      expect([...new URLSearchParams(query)]).toEqual([["id", publicationId], ["tab", "public"]]);
      expect(link.rel).toContain("noopener");
    }
    await act(async () => root.render(<WorkPreview module="reviews" row={{id: "unpublished"}} />));
    expect(host.querySelector("a[target='_blank']")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllEnvs();
  }
});

test("未配置用户端入口时显示快照提示，不跳转到固定的本地端口", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    for (const address of ["", "  "]) {
      vi.stubEnv("VITE_CLIENT_APP_URL", address);
      await act(async () => root.render(<WorkPreview module="reviews" row={{
        id: "review-private", publication_id: "publication", snapshot: { name: "送审作品" }
      }} />));
      expect(host.querySelector("a[target='_blank']")).toBeNull();
      expect(host.textContent).toContain("用户端入口尚未配置，可在此查看送审快照。");
      expect(host.textContent).toContain("送审作品");
    }
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllEnvs();
  }
});

test("开发环境未配置入口时也不猜测本地用户端端口", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubEnv("VITE_CLIENT_APP_URL", undefined);
  vi.stubEnv("DEV", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<WorkPreview module="reviews" row={{
      id: "review", publication_id: "publication", snapshot: {kind: "character"}
    }} />));
    expect(host.querySelector("a[target='_blank']")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllEnvs();
  }
});

test("未公开与未批准作品不提供公开链接，已发布作品复审仍能打开公开版", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubEnv("VITE_CLIENT_APP_URL", "https://client.example/webapp2/");
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    for (const [visibility, moderation_status] of [["private", "pending"], ["public", "taken_down"], ["unlisted", "approved"], ["public", "approved"]]) {
      vi.mocked(adminRequest).mockResolvedValueOnce({visibility, moderation_status});
      await act(async () => root.render(<WorkPreview module="reviews" row={{
        id: "review", status: "pending", publication_id: "publication", snapshot: {kind: "character"}
      }} />));
      expect(Boolean(host.querySelector("a[target='_blank']"))).toBe(moderation_status === "approved" && visibility !== "private");
    }
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllEnvs();
  }
});

test("v0 不借用 v1 用户端地址，查询失败也不生成公开链接", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubEnv("VITE_CLIENT_APP_V1_URL", "https://v1.example/webapp2/");
  vi.stubEnv("VITE_CLIENT_APP_V0_URL", "");
  const mockSession = vi.spyOn(session, "useAdmin").mockReturnValue({
    target: adminTargets.find(target => target.version === "v0")!, token: "", profile: {}, loginMethod: "",
    setProfile: () => {}, logout: () => {}, passwordSaved: () => {},
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<WorkPreview module="reviews" row={{id: "review", publication_id: "publication"}} />));
    expect(host.querySelector("a[target='_blank']")).toBeNull();
    expect(host.textContent).toContain("用户端入口尚未配置");
    mockSession.mockRestore();
    vi.mocked(adminRequest).mockRejectedValueOnce(new Error("network"));
    await act(async () => root.render(<WorkPreview module="reviews" row={{id: "review", publication_id: "publication"}} />));
    expect(host.querySelector("a[target='_blank']")).toBeNull();
    expect(host.textContent).toContain("暂时无法确认用户端作品的公开状态");
  } finally {
    await act(async () => root.unmount());
    mockSession.mockRestore();
    vi.unstubAllEnvs();
  }
});

test("待审作品在管理端打开本轮快照，长设定默认折叠且不展示原始数据", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubEnv("VITE_CLIENT_APP_URL", "");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<WorkPreview module="reviews" row={{
      id: "pending-review", status: "pending", publication_id: "publication",
      internal_metadata: "不应显示的内部数据",
      snapshot: { name: "送审新版本", content: {
        subtitle: "本轮摘要", opening: "你好，这是本轮开场白。", identity: "详细角色设定",
        presentation: { showcase: "<div>本轮展示卡</div>" },
      } },
    }} />));
    expect(host.textContent).not.toContain("不应显示的内部数据");
    expect(host.textContent).not.toContain("完整送审快照与元数据");
    expect(host.textContent).not.toContain('"showcase"');
    const settings = [...host.querySelectorAll("details")].find(node => node.textContent?.includes("详细角色设定"));
    expect(settings?.open).toBe(false);
    const trigger = [...host.querySelectorAll("button")].find(node => node.textContent === "打开送审作品")!;
    await act(async () => trigger.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("本轮送审快照 · 用户视角只读预览");
    expect(dialog.textContent).toContain("送审新版本");
    const frame = dialog.querySelector("iframe")!;
    expect(frame.getAttribute("srcdoc")).toContain("本轮展示卡");
    expect(frame.getAttribute("srcdoc")).toContain("你好，这是本轮开场白。");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(dialog.querySelector("a[target='_blank']")).toBeNull();
    await act(async () => dialog.querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')!.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => trigger.click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllEnvs();
  }
});
