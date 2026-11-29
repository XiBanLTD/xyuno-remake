// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { DashboardIndicators, FailureReasons } from "@/live/dashboard-details";
import { comparisonWindow } from "@/live/overview-comparison";
import type { Row } from "@/live/api";

const period = { from: "2026-11-01T00:00:00.000Z", to: "2026-11-07T23:59:59.999Z" };
const start = Date.parse(period.from), end = Date.parse(period.to);

test("preceding window respects inclusive server bounds and all metric filters", () => {
  const filters = {tenant_id:"t",kind:"story",tag:"tag",author:"a",moderation_status:"approved",push_q:"q",view:"works"};
  const result = comparisonWindow({period,kpis:{},refreshed_at:"2026-11-08T01:00:00Z"}, "7d", filters);
  const q = new URLSearchParams(result.request.split("?")[1]);
  expect(q.get("from")).toBe("2026-10-25T00:00:00.000Z");
  expect(q.get("to")).toBe("2026-10-31T23:59:59.999Z");
  expect(Object.fromEntries(q)).toMatchObject({...filters,view:"overview",range:"custom"});
  expect(comparisonWindow({kpis:{},refreshed_at:period.to}, "7d", {}).request).toBe("");
  expect(comparisonWindow({kpis:{}}, "custom", period).request).toContain("range=custom");
});

function cardValues(data: Row, previous: Row, view = "overview") {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<DashboardIndicators view={view} data={data}
    comparison={{data:previous,start,end,error:"",loading:false}} />);
  return Object.fromEntries(Array.from(host.querySelectorAll("dt"), dt => [dt.textContent, dt.parentElement!.textContent]));
}

test("only real multi-day online data produces daily card trends; period aggregates never produce a line", () => {
  const host = document.createElement("div");
  const data = {kpis:{online_peak:8,dau:20,new_users:3,feature_calls:10,d1_retention:.2,active_works:2,average_online_minutes:4},
    duration_buckets:[{value:2}],kpi_samples:{d1_retention:5},online_series:[
      {captured_at:"2026-11-01T01:00:00Z",logged_in_count:8},
      {captured_at:"2026-11-01T02:00:00Z",logged_in_count:3},
    ]};
  const render = (series: Row[]) => {
    host.innerHTML = renderToStaticMarkup(<DashboardIndicators view="overview" data={{...data,online_series:series}}
      comparison={{data,start,end,error:"",loading:false}} />);
  };
  render(data.online_series);
  expect(host.querySelectorAll(".metric-trend-slot")).toHaveLength(0);
  render([...data.online_series,{captured_at:"2026-11-02T02:00:00Z",logged_in_count:0}]);
  expect(host.querySelectorAll(".metric-trend-slot")).toHaveLength(2);
  const cards = [...host.querySelectorAll("dl > div")];
  expect(cards.filter(card=>card.querySelector(".metric-trend-slot")).map(card=>card.querySelector("dt")?.textContent))
    .toEqual(["最近采样在线","区间在线峰值"]);
  expect(host.textContent).toContain("每日末次采样");
  expect(host.textContent).toContain("每日在线峰值");
  expect(host.textContent).not.toContain("前期 → 本期");
});

test("missing, loading and unavailable comparisons remain text without fabricated chart samples", () => {
  const host = document.createElement("div");
  for (const state of [{loading:true,error:""},{loading:false,error:"读取失败"},{loading:false,error:""}]) {
    host.innerHTML = renderToStaticMarkup(<DashboardIndicators view="overview" data={{kpis:{new_users:2}}}
      comparison={{data:null,start,end,...state}} />);
    expect(host.querySelectorAll(".metric-trend-slot")).toHaveLength(0);
    expect(host.textContent).toContain("本期无可比样本");
    if (state.error) expect(host.textContent).toContain("环比暂不可用");
    else if (!state.loading) expect(host.textContent).toContain("前一期无可比样本");
  }
});

test("overview dedicates two wide cards to online metrics and reports the latest tied peak time", () => {
  const host = document.createElement("div");
  const samples = [
    {captured_at:"2026-11-03T02:00:00Z",logged_in_count:0},
    {captured_at:"2026-11-02T02:00:00Z",logged_in_count:9},
    {captured_at:"2026-11-01T01:00:00Z",logged_in_count:9},
  ];
  host.innerHTML = renderToStaticMarkup(<DashboardIndicators view="overview" data={{online_series:samples,kpis:{online_peak:9}}}
    comparison={{data:null,start,end,error:"",loading:false}} />);
  const cards = [...host.querySelectorAll(".overview-metric")];
  expect(cards).toHaveLength(8);
  expect(cards.slice(0,2).every(card => card.classList.contains("overview-metric-wide"))).toBe(true);
  expect(cards.slice(2).every(card => !card.classList.contains("overview-metric-wide"))).toBe(true);
  expect(cards[0].querySelector(".overview-metric-number")?.textContent).toBe("0人");
  expect(cards[0].querySelector("time")?.dateTime).toBe(samples[0].captured_at);
  expect(cards[1].querySelector("time")?.dateTime).toBe(samples[1].captured_at);
  expect(cards[0].querySelector(".overview-metric-reading .overview-metric-comparison")).not.toBeNull();
});

test("rates use percentage points, zero baselines report counts, live snapshots compare adjacent samples", () => {
  const data = {kpis:{new_users:3,d1_retention:.2,feature_calls:7,online_peak:0},kpi_samples:{d1_retention:10,api_success_rate:0},
    online_series:[{captured_at:period.from,logged_in_count:2},{captured_at:period.to,logged_in_count:3}]};
  const cards = cardValues(data,{kpis:{new_users:0,d1_retention:.125,online_peak:0},kpi_samples:{d1_retention:8},online_series:[]});
  expect(cards["最近采样在线"]).toContain("较上次快照 +50%");
  expect(cards["新增用户"]).toContain("+3人（基期为 0）");
  expect(cards["次日留存"]).toContain("+7.5 个百分点");
  expect(cards["功能使用次数"]).toContain("7次前一期无可比样本");
  expect(cards["区间在线峰值"]).toContain("前一期无可比样本");
  expect(cardValues({online:{logged_in_count:0},series:[]}, {}, "realtime")["登录在线"]).toContain("—暂无快照");
});

test("real-time cards use the scoped sample even while trend data is cached", () => {
  const history = {captured_at: period.from, running_tasks: 9};
  const data = {sample_status:"fresh", sampled_at:period.to, online:{captured_at:period.to, running_tasks:0}, series:[history]};
  expect(cardValues(data, {}, "realtime")["待处理及运行中任务"]).toContain("0暂无上一快照");
  expect(cardValues({...data, sample_status:"missing", sampled_at:null, online:{}}, {}, "realtime")["待处理及运行中任务"]).toContain("—暂无快照");
});

test("business failure summaries show a translated reason and disclose the code only in details", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<FailureReasons items={[
    { label: "会话存档数量已达上限", error_code: "save_limit_reached", count: 2 },
    { error_code: "demo_timeout", count: 20 },
  ]} />);
  expect(host.querySelector("tbody tr")?.textContent).toContain("会话存档数量已达上限");
  expect(host.querySelector("details")?.open).toBe(false);
  expect(host.querySelector("details code")?.textContent).toBe("save_limit_reached");
  expect(host.textContent).not.toContain("demo_timeout");
});
