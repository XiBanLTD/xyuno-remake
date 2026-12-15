import {expect,test} from 'vitest';
import {managedPriceState,accessChecks} from '@/live/domains/billing/model-prices';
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
