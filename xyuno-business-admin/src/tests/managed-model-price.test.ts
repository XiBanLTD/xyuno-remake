import {expect,test} from 'vitest';
import {managedPriceState,accessChecks,currentPriceReference} from '@/live/domains/billing/model-prices';
test('受管价格缺失停用及版本错误拒绝，只有真实匹配启用版本可用',()=>{
 const model={pricing_ref:'price:m:3'};
 expect(managedPriceState(undefined,model)).toContain('缺失');
 expect(managedPriceState({model:'m',revision:3,enabled:false,mode:'free'},model)).toContain('停用');
 expect(managedPriceState({model:'m',revision:4,enabled:true},model)).toContain('版本不匹配');
 expect(managedPriceState({model:'m',revision:3,enabled:true},model)).toBeUndefined();
 expect(managedPriceState(undefined,{id:'m'})).toBeUndefined();
});

test('未受管保持旧免费规则，受管版本错误给出拒绝说明',()=>{
 expect(accessChecks({model:'m',enabled:true},undefined,{state:'active',models:[{id:'m'}]},true,false)[0].text).toContain('当前免费');
 expect(accessChecks({model:'m',enabled:true},{model:'m',enabled:true,revision:2},{state:'active',models:[{id:'m',pricing_ref:'price:m:1'}]},true,false)[0].text).toContain('调用将被拒绝');
});

 test('仅分发模型按公开 ID 核对受管售价，不误报为免费',()=>{
 const checks=accessChecks(undefined,undefined,{state:'active',models:[{id:'published',pricing_ref:'price:published:1'}]},true,false,'published');
 expect(checks.some(check=>check.price && check.text.includes('受管售价缺失'))).toBe(true);
 expect(checks.some(check=>check.text.includes('当前免费'))).toBe(false);
 });

test('当前价格引用要求启用且正版本，不将草稿版本标作可发布',()=>{
 expect(currentPriceReference({enabled:true,revision:0},'m')).toContain('无法用于发布');
 expect(currentPriceReference({enabled:false,revision:3},'m')).toContain('无法用于发布');
 expect(currentPriceReference({enabled:true,revision:3},'m')).toBe('price:m:3');
});

test('显式受管坏引用和无效版本拒绝，旧无引用字段不改免费规则',()=>{
 expect(managedPriceState(undefined,{id:'m',pricing_ref:''})).toContain('引用缺失或无效');
 expect(managedPriceState(undefined,{id:'m',pricing_ref:'legacy'})).toContain('引用缺失或无效');
 expect(managedPriceState({model:'m',enabled:true,revision:0},{pricing_ref:'price:m:1'})).toContain('版本无效');
 expect(managedPriceState(undefined,{id:'m'})).toBeUndefined();
 expect(accessChecks({model:'m',enabled:true},undefined,{state:'unavailable'},false,false,'m').some(c=>c.text.includes('当前免费'))).toBe(false);
 expect(currentPriceReference({enabled:true,revision:1.5},'m')).toContain('无法用于发布');
});
