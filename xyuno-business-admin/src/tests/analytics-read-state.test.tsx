// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({token:"test",profile:{},target:{}}) }));
const query = vi.hoisted(() => ({view:"works",range:"24h"}));
vi.mock("@/live/infra/query", () => ({ useQuery: () => [query,vi.fn()] }));
vi.mock("@/live/infra/api", async original => ({...await original<object>(),adminRequest: (...args:unknown[]) => request(...args)}));
const request = vi.fn();
import { Analytics } from "@/live/domains/analytics/dashboard";

test("作品首次读取不显示空图，成功空结果只显示一次，刷新失败保留作品且可重试", async () => {
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let finish!: (value: unknown) => void;
  request.mockImplementationOnce(() => new Promise(resolve=>{finish=resolve;}));
  try {
    await act(async () => root.render(<Analytics />));
    expect(host.textContent).not.toContain("作品热度 Top10");
    expect(host.textContent).not.toContain("所选时段暂无作品");
    await act(async () => finish({works:[]}));
    expect(host.textContent?.match(/所选时段暂无作品/g)).toHaveLength(1);
    expect(host.textContent).not.toContain("暂无可查看趋势的作品");
    request.mockResolvedValueOnce({works:[{id:"a",name:"测试作品",heat:1}]});
    const refresh = () => [...host.querySelectorAll("button")].find(b=>b.textContent==="读取最新数据")!;
    await act(async () => refresh().click());
    expect(host.textContent).toContain("测试作品");
    request.mockRejectedValueOnce(new Error("读取失败"));
    await act(async () => refresh().click());
    expect(host.textContent).toContain("测试作品");
    expect(host.textContent).not.toContain("未能加载数据看板");
    request.mockResolvedValueOnce({});
    await act(async () => refresh().click());
    expect(host.textContent?.match(/所选时段暂无作品/g)).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("总览全空热榜合并，独立卡片使用量仍可查看", async () => {
  query.view = "overview";
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  request.mockResolvedValueOnce({works_top:[],authors_top:[],genres_top:[],cards_top:[]});
  try {
    await act(async () => root.render(<Analytics />));
    expect(host.textContent?.match(/所选时段暂无内容热度记录/g)).toHaveLength(1);
    expect(host.textContent).not.toContain("热门作者 Top10");
    request.mockResolvedValueOnce({cards_top_by_usage:[{id:"a",name:"使用量卡片",uses:4}]});
    await act(async () => [...host.querySelectorAll("button")].find(b=>b.textContent==="读取最新数据")!.click());
    await act(async () => [...host.querySelectorAll("button")].find(b=>b.textContent==="使用量")!.click());
    expect(host.textContent).toContain("使用量卡片");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    query.view = "works";
  }
});
test("推流页权重变更超过 100 条时提示只显示最近记录，没有更多时不提示", async () => {
  query.view = "push";
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const audit = {publication_id:"p1",action:"boost",old_multiplier_bps:10000,new_multiplier_bps:15000,reason:"活动",created_at:"2026-12-28T00:00:00Z",actor_id:"operator"};
  request.mockResolvedValueOnce({works:[],audits:[audit,audit],audits_has_more:true});
  try {
    await act(async () => root.render(<Analytics />));
    expect(host.textContent).toContain("仅显示最近 2 条权重变更，更早的记录未列出。");
    request.mockResolvedValueOnce({works:[],audits:[audit],audits_has_more:false});
    await act(async () => [...host.querySelectorAll("button")].find(b=>b.textContent==="刷新")!.click());
    expect(host.textContent).not.toContain("仅显示最近");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    query.view = "works";
  }
});
