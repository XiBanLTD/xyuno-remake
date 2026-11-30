// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, test, vi } from "vitest";
import { WorkPreview } from "../live/preview";
import { adminRequest } from "../live/api";
import * as session from "../live/session";
import { adminTargets } from "../live/target";

vi.mock("../live/api", async importOriginal => ({
  ...await importOriginal<typeof import("../live/api")>(),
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
