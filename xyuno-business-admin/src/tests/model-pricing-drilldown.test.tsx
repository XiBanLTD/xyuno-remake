// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { modelPricingReturnSearch, modelDetailSelection, HistoricalPricingEntry } from '@/live/domains/billing/model-prices';
vi.mock('@tanstack/react-router', () => ({Link: ({children}: {children:ReactNode}) => <a>{children}</a>}));
import { appendBillingRequestFilters } from '@/live/domains/billing/model-usage';
import { historicalPricingSearch } from '@/live/domains/billing/model-prices';

test('历史价格下钻固定当天、原租户用户及调用价格，清除当前模型版本和对象', () => {
  expect(historicalPricingSearch({user_id:'u1',tenant_id:'t1',date_from:'2026-01-01',model:'other',model_version:'99',usage_id:'old',cursor:'old',return_account_id:'a1'},
    {date:'2026-12-15',model_id:'m1',pricing_ref:'price:m1:3',price_revision:'3'})).toEqual({
    user_id:'u1',tenant_id:'t1',return_account_id:'a1',model:'m1',date_from:'2026-12-15',date_to:'2026-12-15',pricing_ref:'price:m1:3',price_revision:'3',source:'model-prices-list',model_return_query:JSON.stringify({model:'other',date_from:'2026-01-01',user_id:'u1',tenant_id:'t1',return_account_id:'a1'}),
  });
});
test('未记录历史版本不伪造价格引用或当前版本', () => {
  const search=historicalPricingSearch({}, {date:'2026-12-15',model_id:'m1',pricing_ref:null,price_revision:null});
  expect(search.pricing_ref).toBeUndefined();
  expect(search.price_revision).toBeUndefined();
  expect(search).not.toHaveProperty('model_version');
});

test.each(['pending_reconcile', 'settled,pending_usage'])('历史分组账单请求保留请求与状态 %s，不沿用旧日期或价格', status => {
  const search = historicalPricingSearch({request_id:'r1',status,tenant_id:'t1',user_id:'u1',channel:'chat',date_from:'2026-01-01',date_to:'2026-01-02',pricing_ref:'price:old:1',price_revision:'1'},
    {date:'2026-12-15',model_id:'m1',pricing_ref:'price:m1:3',price_revision:'3'});
  const params = new URLSearchParams();
  appendBillingRequestFilters(params, search);
  expect(Object.fromEntries(params)).toEqual({request_id:'r1',status,tenant_id:'t1',user_id:'u1',channel:'chat',date_from:'2026-12-15',date_to:'2026-12-15',model:'m1',pricing_ref:'price:m1:3',price_revision:'3'});
});

test('窄抽屉历史价格使用多行字段展示主要指标，无横向表格', () => {
  const host=document.createElement('div');
  host.innerHTML=renderToStaticMarkup(<HistoricalPricingEntry query={{}} row={{date:'2026-12-15',model_id:'m1',calls:'5',charged_points:'2',failed_calls:'1',pricing_ref:'price:m1:3',price_revision:'3'}} />);
  expect(host.querySelector('table')).toBeNull();
  expect(host.querySelector('a')?.textContent).toContain('查看账单');
  const labels=[...host.querySelectorAll('dt')].map(item=>item.textContent);
  expect(labels).toEqual(['调用数','实扣积分','异常请求数','价格版本','模型版本','供应商故障数','调用价格引用','调用时售价','采购成本','采购成本币种']);
});

test('模型筛选不自动开详情，用量视图忽略详情参数', () => {
  expect(modelDetailSelection({model:'m1',view:'access'})).toBeUndefined();
  expect(modelDetailSelection({model:'m1',record:'m2',view:'usage'})).toBeUndefined();
  expect(modelDetailSelection({model:'m1',record:'m2',view:'access'})).toBe('m2');
});

test.each(['', 'filtered-model'])('历史日账单返回恢复原日期及模型筛选 %s', model => {
  const origin={date_from:'2026-12-10',date_to:'2026-12-16',model,user_id:'u1',return_account_id:'a1'};
  const drilled=historicalPricingSearch(origin,{date:'2026-12-16',model_id:'m1',pricing_ref:'price:m1:1',price_revision:'1'});
  const returned=modelPricingReturnSearch(Object.fromEntries(Object.entries(drilled).filter(([,v])=>v!==undefined)) as Record<string,string>);
  expect(returned).toEqual({date_from:'2026-12-10',date_to:'2026-12-16',...(model ? {model}:{}),user_id:'u1',return_account_id:'a1',record:'m1',view:'access'});
});
