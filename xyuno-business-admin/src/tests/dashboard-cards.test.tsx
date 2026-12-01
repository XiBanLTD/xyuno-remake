// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test } from 'vitest';
import { TopLists } from '@/live/domains/analytics/dashboard-views';
import { useReportSort } from '@/live/shared/lists/report-sort';

test('card metric switches choose the corresponding global Top10 and detail retains both counts', async () => {
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 const host=document.createElement('div');document.body.append(host);
 const root=createRoot(host), details:unknown[]=[];
 const viewed={id:'v',name:'浏览领先',views:15,uses:2},used={id:'u',name:'使用领先',views:3,uses:20};
 function Fixture(){return <TopLists data={{authors_top:[],genres_top:[],cards_top:[viewed],cards_top_by_usage:[used]}} cardSort={useReportSort()} setDetail={row=>details.push(row)} />;}
 try {
  await act(async()=>root.render(<Fixture/>));
  expect(host.textContent).toContain('浏览领先');
  expect(host.textContent).not.toContain('使用领先');
  const usage=[...host.querySelectorAll('button')].find(b=>b.textContent==='使用量')!;
  await act(async()=>usage.click());
  expect(usage.getAttribute('aria-pressed')).toBe('true');
  expect(host.textContent).toContain('使用领先');
  expect(host.textContent).not.toContain('浏览领先');
  await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='使用领先')!.click());
  expect(details).toEqual([{...used,rank:1}]);
 } finally {await act(async()=>root.unmount());host.remove();}
});
