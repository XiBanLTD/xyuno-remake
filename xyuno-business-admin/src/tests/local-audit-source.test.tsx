// @vitest-environment jsdom
import {AccountSourceBadge,isSimulatedAccount} from '@/live/domains/accounts/source';
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,test} from 'vitest';
import {recordSource,RecordBody} from '@/live/domains/content-provenance/display';
import {inspectionSource} from '@/live/domains/content-provenance/inspections';
import {auditRecordSource} from '@/live/security-audit-badges';

test('explicit seed provenance labels generated list and detail without changing metadata or inferring IDs',async()=>{
 const row={id:'normal-id',content:'保持原文',metadata:{ProduceID:'original-id'},source_provenance:{synthetic:true,source:'local_development_examples',batch:'batch-one'}};
 expect(recordSource(row)).toBe('本地模拟样例');expect(recordSource({id:'seed_audit_content_20261203_job_33'})).toBe('实时生成留存');expect(recordSource({source:'历史快照'})).toBe('历史快照');
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});const host=document.createElement('div'),root=createRoot(host);
 try{await act(async()=>root.render(<RecordBody record={row}/>));expect(host.textContent).toContain('本地模拟样例');expect(host.textContent).not.toContain('非真实模型生成');expect(host.textContent).not.toContain('batch-one');expect(host.textContent).toContain('保持原文');expect(row.metadata.ProduceID).toBe('original-id');}finally{await act(async()=>root.unmount());}
});
test('simulated files keep actual inspection distinct from real-origin files and historical outcomes',()=>{
 expect(inspectionSource({provenance:{kind:'local_example',synthetic:true}})).toBe('文件核验');expect(inspectionSource({provenance:{kind:'local_example'}})).toBe('文件核验');expect(inspectionSource({provenance:{kind:'historical_snapshot'}})).toBe('历史核验记录');
 expect(auditRecordSource({raw:{provenance:{kind:'synthetic'}}})).toBe('脱敏模拟');expect(auditRecordSource({raw:{provenance:{kind:'historical_snapshot'}}})).toBe('历史快照');expect(auditRecordSource({id:'brief_prefix_only'})).toBe('未声明来源');
});
test('account sample labels require persisted display provenance, never an ID prefix',async()=>{
 expect(isSimulatedAccount({id:'seed_audit_content_20261203_account_9'})).toBe(false);
 const row={id:'ordinary-id',display:{name:'示例',local_seed:{synthetic:true,batch:'account-batch'}}};expect(isSimulatedAccount(row)).toBe(true);
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});const host=document.createElement('div'),root=createRoot(host);
 try{await act(async()=>root.render(<AccountSourceBadge row={row}/>));expect(host.textContent).toContain('模拟账号');expect(host.querySelector('[title]')?.getAttribute('title')).toBe('批次：account-batch');}finally{await act(async()=>root.unmount());}
});
