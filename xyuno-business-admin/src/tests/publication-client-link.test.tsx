// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { WorkPreview } from "../live/preview";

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
