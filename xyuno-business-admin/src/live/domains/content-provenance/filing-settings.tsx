import { useState } from 'react';
import { SelectControl, DeferredLoading } from '@xinyuzhou/admin-ui';
import { GuardedDialog } from '@/components/shared/dialog';
import { Button } from '@/components/ui/button';
import { useAdmin } from '../../auth/session';
import { adminRequest, ApiError, rows, str, type Row } from '../../infra/api';
import { useResourceRead } from '../../infra/resource';
import { filingStatusNames } from './display';
const path='product/content-provenance/filing-settings';
const identity=(row:Row)=>JSON.stringify([row.tenant_id,row.model]);
export function FilingSettingsDialog({onClose,onSaved}:{onClose:()=>void;onSaved:()=>void}) {
 const {token}=useAdmin(),read=useResourceRead(path);
 const [selected,setSelected]=useState(''),[edited,setEdited]=useState<string>(),[busy,setBusy]=useState(false),[unknown,setUnknown]=useState(false),[error,setError]=useState('');
 const items=rows(read.data?.items),row=items.find(item=>identity(item)===(selected||identity(items[0]||{})));
 const original=str(row?.status)||'not_recorded',status=edited??original,dirty=status!==original;
 async function save(){
  if(!row||busy)return;setBusy(true);setError('');
  try {
   if(unknown){
    const result=await adminRequest(token,path),current=rows(result.items).find(item=>identity(item)===identity(row));
    if(current&&Number(current.revision)===Number(row.revision)+1&&current.status===status){onSaved();return;}
    setUnknown(false);setEdited(undefined);read.refresh();setError('已重新读取当前配置，请核对后重新编辑。');return;
   }
   await adminRequest(token,path,'PUT',{tenant_id:row.tenant_id,model:row.model,status,revision:row.revision});onSaved();
  }catch(e){setError((e as Error).message);if(e instanceof ApiError&&e.uncertain)setUnknown(true);else if(e instanceof ApiError&&e.status===409){setEdited(undefined);read.refresh();}}
  finally{setBusy(false);}
 }
 return <GuardedDialog title="备案配置" description="按租户与模型保存当前备案状态，适用于该租户同模型的全部台账记录；不修改原始内容或生成时的历史状态。" onClose={onClose} dirty={dirty} busy={busy||unknown} wide footer={<Button disabled={busy||!row||(!dirty&&!unknown)} onClick={()=>void save()}>{busy?'正在处理…':unknown?'核对保存结果':'保存备案配置'}</Button>}>
  {read.loading&&<DeferredLoading>正在读取备案配置…</DeferredLoading>}
  {(read.error||error)&&<p role="alert" className="text-sm text-destructive">{error||read.error}</p>}
  {row?<><label className="admin-form-field"><span>租户与模型</span><SelectControl aria-label="租户与模型" value={identity(row)} disabled={busy||unknown||dirty} onValueChange={value=>{setSelected(value);setEdited(undefined);setError('');}}>{items.map(item=><option key={identity(item)} value={identity(item)}>{str(item.tenant_id)} · {str(item.model)}</option>)}</SelectControl></label>
  <label className="admin-form-field"><span>备案状态</span><SelectControl aria-label="备案状态配置" value={status} disabled={busy||unknown} onValueChange={setEdited}>{Object.entries(filingStatusNames).map(([key,label])=><option key={key} value={key}>{label}</option>)}</SelectControl></label>
  <p className="text-xs text-muted-foreground">根据实际备案结果人工维护，不会自动查询或完成监管备案。未标明模型的内容保持“未留存”。修改状态后请先保存或改回原值，再选择其他模型。</p>
  </>:!read.loading&&!read.error&&<p className="text-sm text-muted-foreground">暂无带明确模型标识的可配置记录。</p>}
 </GuardedDialog>;
}
