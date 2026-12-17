import {renderToStaticMarkup} from 'react-dom/server';
import {expect,test} from 'vitest';
import {GuardrailDetails} from '@/live/domains/billing/model-prices';
test('防护展示真实策略版本与来源，不混用模型版本或冒认检测通过',()=>{
 const html=renderToStaticMarkup(<GuardrailDetails distribution={{state:'active',sequence:'7'}} model={{version:3,guardrail_policy_ref:'p',guardrail_policy:{ref:'p',configured:true,available:true,mode:'observe',source:'business_configuration',version:'policy-2'}}}/>);
 expect(html).toContain('policy-2');expect(html).toContain('v3');expect(html).toContain('仅观察');expect(html).toContain('业务端策略配置');expect(html).toContain('不代表检测通过');
});
test('未登记版本、未登记策略与快照不可用分别呈现',()=>{
 const html=renderToStaticMarkup(<GuardrailDetails distribution={{state:'active'}} model={{version:8,guardrail_policy_ref:'missing',guardrail_policy:{ref:'missing',configured:false,available:false,mode:null}}}/>);
 expect(html).toContain('未登记');expect(html).toContain('未确认');
 expect(renderToStaticMarkup(<GuardrailDetails distribution={{state:'unavailable'}}/>)).toContain('无法确认');
 expect(renderToStaticMarkup(<GuardrailDetails distribution={{state:'active'}}/>)).toContain('未收录');
});

test('引用不符不显示策略已生效',()=>{
 const html=renderToStaticMarkup(<GuardrailDetails distribution={{state:'active'}} model={{guardrail_policy_ref:'a',guardrail_policy:{ref:'b',configured:true,available:true,mode:'observe',version:'wrong-version',source:'business_configuration'}}}/>);
 expect(html).toContain('策略引用不符');expect(html).not.toContain('wrong-version');expect(html).not.toContain('业务端策略配置');expect(html).not.toContain('配置就绪</dd>');
});

test('旧接口没有策略配置字段保持未确认',()=>{
 const html=renderToStaticMarkup(<GuardrailDetails distribution={{state:'active'}} model={{guardrail_policy_ref:'a'}}/>);
 expect(html).toContain('未确认');expect(html).not.toContain('策略引用不符');expect(html).toContain('受管文本推理');
});
