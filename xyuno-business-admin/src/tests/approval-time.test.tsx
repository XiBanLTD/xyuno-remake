// @vitest-environment jsdom
import "./ui-controls";
import {act, type ReactNode} from "react";
import {createRoot, type Root} from "react-dom/client";
import {afterEach,beforeEach,expect,test,vi} from "vitest";
import {WorkOrdersPage} from "../live/domains/workflows/orders";
import {OperationsDetail} from "../live/shared/operations/record-detail";
import {date} from "../live/domains/workflows/shared";
import { defaultAdminTarget } from "../live/infra/target";

const state=vi.hoisted(()=>({query:{} as Record<string,string>}));
vi.mock("../live/infra/query",()=>({useQuery:()=>[state.query,vi.fn()]}));
vi.mock("../live/auth/session",()=>({useAdmin:()=>({token:"fixture",target:defaultAdminTarget,profile:{role:"superadmin"}})}));
vi.mock("@tanstack/react-router",()=>({Link:({children}:{children:ReactNode})=><span>{children}</span>}));
let host:HTMLDivElement,root:Root;
beforeEach(()=>{
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  state.query={};
  host=document.createElement("div");document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
const approvedAt="2026-11-23T02:10:00Z";
const order={id:"approved",display_title:"已通过的作品",source:"publication",domain:"review",state:"completed",conclusion:"approved",approved_at:approvedAt,
  created_at:"2026-11-20T01:00:00Z",config:{name:"审核流程",checks:[]},evidence:{snapshot:{name:"作品快照"}},history:[]};
test("工单列表与详情展示独立的通过时间，未通过的完成工单显示短横线",async()=>{
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({items:[order,{...order,id:"rejected",conclusion:"rejected",approved_at:null}]})));
  await act(async()=>root.render(<WorkOrdersPage/>));
  expect([...host.querySelectorAll("th")].map(cell=>cell.textContent)).not.toContain("通过时间");
  await act(async()=>host.querySelector<HTMLButtonElement>('button[aria-label="编辑列"]')!.click());
  const approvedColumn=[...document.querySelectorAll('[aria-label="编辑列"] label')].find(node=>node.textContent==="通过时间")!;
  await act(async()=>approvedColumn.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
  await act(async()=>host.querySelector<HTMLButtonElement>('button[aria-label="编辑列"]')!.click());
  const headers=[...host.querySelectorAll("th")].map(cell=>cell.textContent);
  expect(headers).toContain("通过时间");
  const listRows=[...host.querySelectorAll("tbody tr")];
  expect(listRows[0].textContent).toContain(date(approvedAt));
  expect(listRows[1].querySelector("td:last-child")?.textContent).toBe("-");
  state.query={record:"approved"};
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json(order)));
  await act(async()=>root.render(<WorkOrdersPage/>));
  const field=[...host.querySelectorAll("dt")].find(node=>node.textContent==="通过时间");
  expect(field?.nextElementSibling?.textContent).toBe(date(approvedAt));
});
test("关联业务详情始终显示通过时间，缺失审计时间显示短横线",async()=>{
  for(const module of ["creators","reports","tickets"]){
    await act(async()=>root.render(<OperationsDetail module={module} row={{status:"pending"}}/>));
    const field=[...host.querySelectorAll("dt")].find(node=>node.textContent==="通过时间");
    expect(field?.nextElementSibling?.textContent).toBe("-");
  }
});

test("工作台操作队列的日期传给服务端，筛选呈现实际口径",async()=>{
  for(const queue of ["handled","reviewed"]){
    state.query={queue,activity_date:"2026-11-19"};
    const fetcher=vi.fn(async(_url:string)=>Response.json({items:[]}));
    vi.stubGlobal("fetch",fetcher);
    await act(async()=>root.render(<WorkOrdersPage/>));
    const url=new URL(fetcher.mock.calls[0][0] as string,"http://local");
    expect(url.searchParams.get("queue")).toBe(queue);
    expect(url.searchParams.get("activity_date")).toBe("2026-11-19");
    expect(host.querySelector('[aria-label="操作日期（北京时间）：2026-11-19"]')).not.toBeNull();
  }
});

test.each([
  ['assigned', 'undecided', null],
  ['completed', 'rejected', null],
  ['completed', 'approved', 'invalid-time'],
])('v1 工单 %s/%s 缺失或无效通过时间不借用其他时间', async (status, conclusion, approved_at) => {
  state.query = { record: `detail-${conclusion}` };
  const reason = '第一行审核原因\n' + '长理由与对象'.repeat(80);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...order, id: state.query.record, state: status, conclusion, approved_at, reason, case_id: 'long-id'.repeat(80), completed_at: approvedAt, updated_at: approvedAt })));
  await act(async () => root.render(<WorkOrdersPage />));
  const field = [...host.querySelectorAll('dt')].find(node => node.textContent === '通过时间');
  expect(field?.nextElementSibling?.textContent).toBe('-');
  expect(host.textContent).not.toContain('Invalid Date');
  const reasonField = [...host.querySelectorAll('dt')].find(node => node.textContent === '审核原因');
  expect(reasonField?.nextElementSibling?.textContent).toBe(reason);
  expect(host.textContent).toContain('作品发布审核');
  expect(host.querySelector('details summary')?.textContent).toBe('工单信息');
});
