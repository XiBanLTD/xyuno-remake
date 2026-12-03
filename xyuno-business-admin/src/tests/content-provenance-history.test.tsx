// @vitest-environment jsdom
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,test} from 'vitest';
import {normalize,RecordBody,displayId} from '@/live/domains/content-provenance/display';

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
  const info=host.querySelector('[aria-label="溯源信息"]')!;
  expect([...info.querySelectorAll('dd')].filter(node=>node.textContent==='未留存')).toHaveLength(7);
 }finally{await act(async()=>root.unmount());host.remove();}
});

test('七个协议键与算法和预览集中常显，区分空值与缺失，模型编号不冒充算法名称',async()=>{
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 const id='aigc_'+ 'b'.repeat(64), hash='c'.repeat(64);
 const row={id,content_type:'text',content:'实际生成内容',configuration_status:'configured',model:'model-provider-id',metadata:{Label:'1',ContentProducer:'南京芯伴智能科技有限公司',ProduceID:id,ReservedCode1:hash,ContentPropagator:'南京芯伴智能科技有限公司',PropagateID:'',ReservedCode2:''}};
 try{
  await act(async()=>root.render(<RecordBody record={row}/>));
  const core=host.querySelector('[aria-label="溯源信息"]')!;
  expect(host.firstElementChild?.firstElementChild).toBe(core);
  expect(core.textContent).toContain('AI 生成文本');expect(core.textContent).toContain('南京芯伴智能科技有限公司');
  expect([...core.querySelectorAll('dd')].map(node=>node.textContent)).toContain(id);
  expect([...core.querySelectorAll('dd')].map(node=>node.textContent)).toContain(hash);
  expect(core.querySelector('.truncate')).toBeNull();
  expect(core.querySelector('[aria-label="留存内容预览"]')?.textContent).toBe(row.content);
  expect(core.querySelector('details')).toBeNull();
  expect(core.textContent).toContain('算法名称未配置');
  expect(core.textContent).not.toContain('model-provider-id');
  for(const key of Object.keys(row.metadata))expect([...core.querySelectorAll('dt')].some(node=>node.textContent?.endsWith(key))).toBe(true);
  expect(core.textContent).toContain('空值（键已留存）');
  expect(core.textContent).not.toContain('未留存');
  const business=host.querySelector('details')!;
  expect(business.open).toBe(false);expect(business.querySelector('summary')?.textContent).toBe('业务关联与留存信息');
  expect(host.querySelectorAll('details')).toHaveLength(1);
  await act(async()=>root.render(<RecordBody record={{...row,algorithm_name:'芯宇宙智能内容生成算法'}}/>));
  expect(host.querySelector('[aria-label="溯源信息"]')?.textContent).toContain('芯宇宙智能内容生成算法');
 }finally{await act(async()=>root.unmount());host.remove();}
});

test('正式登记编号与实际登记时间独立于原始元数据，旧补录不再作为展示来源',async()=>{
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 const row={id:'history-one',produce_id:'c6a8d8f0-754c-4112-a38b-24d8ec7f55a1',attachment_id:'d6a8d8f0-754c-4112-a38b-24d8ec7f55a1',registered_at:'2026-12-03T01:00:00Z',metadata:null,content:'历史原文',configuration_status:'historical_unmarked',created_at:'2026-11-17T01:00:00Z',implicit_label_status:'missing',supplemental_status:'recorded',supplemental_metadata:{ProduceID:'supplement-old'}};
 try{
  await act(async()=>root.render(<RecordBody record={row}/>));
  expect(host.textContent).toContain(row.produce_id);expect(host.textContent).toContain('编号及附件登记时间');expect(host.textContent).toContain('不代表原始文件在生成时已含标识');expect(host.textContent).not.toContain('supplement-old');expect(host.textContent).not.toContain('历史补录');
  expect(normalize(row).produce_id).toBe(row.produce_id);expect(normalize(row).metadata).toBeNull();
 }finally{await act(async()=>root.unmount());host.remove();}
});


test('只去除已知业务前缀，保留编号主体和未知前缀',()=>{
 for(const prefix of ['history_','aigc_','task_','acc_'])expect(displayId(prefix+'part_one_123')).toBe('part_one_123');
 expect(displayId('unknown_part_one_123')).toBe('unknown_part_one_123');expect(displayId(null)).toBe('');
});


test('内容属性按内容类型解释 Label=1，素材和未知标识保持原义',async()=>{
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 const row={id:'generated-one',configuration_status:'configured',metadata:{Label:'1'},preview_url:'https://fixture.test/generated.webp'};
 try{
  for(const [content_type,expected] of [['text','文本'],['image','图片'],['audio','音频'],['video','视频'],['unknown','内容']]){
   await act(async()=>root.render(<RecordBody record={{...row,content_type}}/>));
   const core=host.querySelector('[aria-label="溯源信息"]')!;
   expect(core.textContent).toContain(`AI 生成${expected}`);
   expect(core.textContent).not.toContain('未发现对应 AI 图片生成记录');
   if(content_type==='image')expect(core.querySelector('img')?.getAttribute('src')).toBe(row.preview_url);
  }
  await act(async()=>root.render(<RecordBody record={{...row,content_type:'text',metadata:{Label:'2'}}}/>));
  const labelRow=[...host.querySelectorAll('dt')].find(node=>node.textContent==='内容属性Label')?.nextElementSibling;
  expect(labelRow?.textContent).toBe('2');
  for(const configuration_status of ['existing_image_asset',undefined]){
   await act(async()=>root.render(<RecordBody record={{...row,content_type:'image',configuration_status,metadata:null}}/>));
   expect(host.textContent).toContain('未发现对应 AI 图片生成记录');
   expect(host.textContent).not.toContain('AI 生成图片');
  }
 }finally{await act(async()=>root.unmount());host.remove();}
});


test('图片详情区分素材字节摘要与生成来源，展示直接关联而不伪造请求',async()=>{
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 try{
  await act(async()=>root.render(<RecordBody record={{id:'asset_one',content_type:'image',configuration_status:'existing_image_asset',asset_sha256:'material-sha256',asset_sha1:'material-sha1',asset_bytes:370540,asset_references:[{kind:'work',id:'work-one',name:'关联作品名称'},{kind:'conversation',id:'conv-one',name:'直接关联会话'}]}}/>));
  const fields=[...host.querySelectorAll('details dt')];
  const field=(name:string)=>fields.find(node=>node.textContent===name)?.nextElementSibling?.textContent;
  expect(field('素材 SHA-256')).toBe('material-sha256');expect(field('素材 SHA1')).toBe('material-sha1');expect(field('原文 SHA-256')).toBeUndefined();
  expect(field('任务ID')).toBe('不适用（未关联图片生成记录）');expect(field('主体名称')).toBe('不适用（未关联图片生成记录）');
  expect(field('关联作品')).toContain('work-one');expect(field('关联会话')).toContain('conv-one');expect(field('关联发布')).toBe('未关联');
  expect(host.textContent).not.toContain('未留存原文件字节，无法补算');
 }finally{await act(async()=>root.unmount());host.remove();}
});


test('图片业务示例展示完整生成链，素材摘要和文件标识保持独立',async()=>{
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 try{
  await act(async()=>root.render(<RecordBody record={{id:'asset_example',asset_display_url:'https://www.xyuno-ai.com/webapp2-assets/asset_example.webp',preview_display_url:'https://www.xyuno-ai.com/webapp2-assets/asset_example.webp',asset_storage_path:'webapp2-assets/asset_example.webp',preview_url:'http://127.0.0.1:18191/local-private-assets/asset_example.webp?signature=test',output_url:'http://127.0.0.1:18191/local-private-assets/asset_example.webp?signature=test',content_type:'image',configuration_status:'local_image_example',content:'故事封面',producer_name:'南京芯伴智能科技有限公司',algorithm_name:'视觉内容生成算法',model:'qwen-image-2.0-pro',job_id:'task_image_example',request_id:'req_image_example',step_name:'image_render',conversation_id:'conv_example',input_summary:'绘制国风故事封面',metadata:{Label:'1',ContentProducer:'南京芯伴智能科技有限公司',ProduceID:'image-id',ReservedCode1:'image-sha256',ContentPropagator:'南京芯伴智能科技有限公司',PropagateID:'image-id',ReservedCode2:'image/webp'},asset_sha256:'image-sha256',asset_sha1:'image-sha1',explicit_label_status:'unknown',implicit_label_status:'missing'}}/>));
  expect(host.textContent).toContain('AI 生成图片');expect(host.textContent).toContain('qwen-image-2.0-pro');expect(host.textContent).toContain('req_image_example');expect(host.textContent).toContain('image_render');expect(host.textContent).toContain('conv_example');expect(host.textContent).toContain('素材 SHA-256');expect(host.textContent).toContain('image-sha1');
  expect(host.textContent).not.toContain('未发现对应 AI 图片生成记录');expect(host.textContent).not.toContain('不适用');expect(host.textContent).not.toContain('生成主体待配置');expect(host.textContent).not.toContain('127.0.0.1');expect(host.textContent).toContain('https://www.xyuno-ai.com/webapp2-assets/asset_example.webp');expect(host.querySelector('a[href^="https://www.xyuno-ai.com"]')).toBeNull();expect(host.querySelector('img')?.getAttribute('src')).toContain('127.0.0.1');
 }finally{await act(async()=>root.unmount());host.remove();}
});
