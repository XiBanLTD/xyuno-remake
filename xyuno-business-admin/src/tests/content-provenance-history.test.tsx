// @vitest-environment jsdom
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,test} from 'vitest';
import {normalize,RecordBody} from '@/live/domains/content-provenance/display';

test('历史回答展示真实来源与未留存状态，不把记录编号展示为生成标识',async()=>{
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 const row={id:'history_'+ 'a'.repeat(64),account_id:'account-one',tenant_id:'tenant-one',content:'历史最终回答',configuration_status:'historical_unmarked',metadata:null,source:'阿里云历史快照（2026-11-17）',implicit_label_status:'missing',explicit_label_status:'unknown'};
 try{
  expect(normalize(row).produce_id).toBeNull();
  await act(async()=>root.render(<RecordBody record={row}/>));
  expect(host.textContent).toContain(row.source);expect(host.textContent).toContain('历史最终回答');
  expect(host.textContent).toContain('历史记录未留存标识');expect(host.textContent).toContain('未添加');
  expect(host.textContent).not.toContain('元数据已留存');
 }finally{await act(async()=>root.unmount());host.remove();}
});

test('正式记录首先展示完整核心标识，模型编号不冒充算法名称，扩展键区分空值与缺失',async()=>{
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 const id='aigc_'+ 'b'.repeat(64), hash='c'.repeat(64);
 const row={id,content_type:'text',content:'实际生成内容',configuration_status:'configured',model:'model-provider-id',metadata:{Label:'1',ContentProducer:'南京芯伴智能科技有限公司',ProduceID:id,ReservedCode1:hash,ContentPropagator:'南京芯伴智能科技有限公司',PropagateID:'',ReservedCode2:''}};
 try{
  await act(async()=>root.render(<RecordBody record={row}/>));
  const core=host.querySelector('[aria-label="核心溯源标识"]')!;
  expect(host.firstElementChild?.firstElementChild).toBe(core);
  expect(core.textContent).toContain('1（AI 生成内容）');expect(core.textContent).toContain('南京芯伴智能科技有限公司');
  expect([...core.querySelectorAll('dd')].map(node=>node.textContent)).toContain(id);
  expect([...core.querySelectorAll('dd')].map(node=>node.textContent)).toContain(hash);
  expect(core.querySelector('.truncate')).toBeNull();
  expect(host.querySelector('[aria-label="生成信息"]')?.textContent).toContain('算法名称未配置');
  expect(host.querySelector('[aria-label="生成信息"]')?.textContent).not.toContain('model-provider-id');
  const extended=host.querySelector('details')!;
  expect(extended.open).toBe(false);expect(extended.textContent).toContain('空值（键已留存）');
  expect(extended.textContent).not.toContain('未留存');
  await act(async()=>root.render(<RecordBody record={{...row,algorithm_name:'芯宇宙智能内容生成算法'}}/>));
  expect(host.querySelector('[aria-label="生成信息"]')?.textContent).toContain('芯宇宙智能内容生成算法');
 }finally{await act(async()=>root.unmount());host.remove();}
});
