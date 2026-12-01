import { expect, test } from "vitest";
import {
  addDays, change, formatDuration, formatWait, heatLevel, isWeekend, matchesQuery, previousRange, resolveRange, shiftRange, sortPeople,
  spanOf, waitHours, type Person,
} from "@/live/domains/workload/model";
const today = "2026-11-25";
test("ranges stay valid, bounded by today and 31 days, and shift by their own length", () => {
  expect(resolveRange(undefined, undefined, today)).toEqual({ from: "2026-11-19", to: today });
  expect(resolveRange("2026-11-01", "2026-11-10", today)).toEqual({ from: "2026-11-01", to: "2026-11-10" });
  for (const [from, to] of [["2026-11-10", "2026-11-01"], ["2026-11-01", "2026-12-01"], ["2026-10-01", "2026-11-25"], ["bad", "2026-11-02"], ["2026-02-30", "2026-03-02"]])
    expect(resolveRange(from, to, today)).toEqual({ from: "2026-11-19", to: today });
  expect(spanOf("2026-10-26", "2026-11-25")).toBe(31);
  expect(shiftRange("2026-11-19", "2026-11-25", -1, today)).toEqual({ from: "2026-11-12", to: "2026-11-18" });
  expect(shiftRange("2026-11-12", "2026-11-18", 1, today)).toEqual({ from: "2026-11-19", to: "2026-11-25" });
  expect(shiftRange("2026-11-19", "2026-11-25", 1, today)).toEqual({ from: "2026-11-19", to: "2026-11-25" });
  expect(previousRange("2026-11-19", "2026-11-25")).toEqual({ from: "2026-11-12", to: "2026-11-18" });
  expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  expect(isWeekend("2026-11-21")).toBe(true);
});
test("durations, waits, changes and heat levels use the documented rules", () => {
  expect([formatDuration(null), formatDuration(45), formatDuration(600), formatDuration(618), formatDuration(5400)]).toEqual(["—", "45秒", "10分", "10分18秒", "1.5小时"]);
  expect([formatWait(5), formatWait(24), formatWait(113)]).toEqual(["5小时", "1天", "4天17小时"]);
  expect(waitHours("2026-11-25T00:00:00Z", Date.parse("2026-11-26T01:30:00Z"))).toBe(25);
  expect(change(112, 100)).toBe(12);
  expect(change(5, 0)).toBeNull();
  expect([0, 1, 30, 60, 80].map(v => heatLevel(v, 100))).toEqual([0, 1, 2, 3, 4]);
  expect(heatLevel(5, 0)).toBe(0);
});
const person = (admin_id: string, handled: number, holding = 0, median: number | null = null): Person => ({
  admin_id, handled, decided: handled, active_seconds: handled * 10, holding, exception: 0, check_issues: 0, transferred_in: 0, transferred_out: 0,
  oldest_holding_since: null, duration_median_seconds: median, duration_p90_seconds: null,
  conclusions: { approved: 0, rejected: 0, upheld: 0, dismissed: 0 }, daily: [],
});
test("people sort by the chosen column with stable ties, missing durations last, and search matches name or account", () => {
  const list = [person("b", 3, 1, 900), person("a", 3, 4, null), person("c", 9, 0, 300)];
  const label = (id: string) => ({ a: "张三", b: "李四", c: "王五" })[id]!;
  expect(sortPeople(list, "total", -1, "handled", label).map(p => p.admin_id)).toEqual(["c", "a", "b"]);
  expect(sortPeople(list, "duration", 1, "handled", label).map(p => p.admin_id)).toEqual(["c", "b", "a"]);
  expect(sortPeople(list, "holding", -1, "handled", label).map(p => p.admin_id)).toEqual(["a", "b", "c"]);
  expect(sortPeople(list, "total", -1, "active", label)[0].admin_id).toBe("c");
  expect(matchesQuery("李", "b", "李四")).toBe(true);
  expect(matchesQuery("ADM", "adm_1", "x")).toBe(true);
  expect(matchesQuery("zzz", "b", "李四")).toBe(false);
});
