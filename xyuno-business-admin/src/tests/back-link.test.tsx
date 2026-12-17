// @vitest-environment jsdom
import { expect, test } from "vitest";
import { readOrigin, useBackSearch } from "@/live/shared/back-link";

test("来源记录当前路径与筛选，并拒绝非站内路径", () => {
  window.history.replaceState({}, "", "/workload?from=2026-12-01&page=%222%22&back=x");
  const { back } = useBackSearch("人员工作量");
  expect(readOrigin(back)).toEqual({ path: "/workload", search: { from: "2026-12-01", page: "2" }, label: "人员工作量" });
  expect(readOrigin(JSON.stringify({ path: "//evil.com", search: {}, label: "x" }))).toBeUndefined();
  expect(readOrigin("not-json")).toBeUndefined();
});
