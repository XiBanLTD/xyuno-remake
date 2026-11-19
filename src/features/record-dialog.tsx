import { useState, useId } from 'react'
import { toast } from 'sonner'
import { GuardedDialog } from '@/components/shared/dialog'
import { Badge } from '@/components/shared/ui'
import { Button } from '@/components/ui/button'
import type { Field, Module, RecordData } from '@/mock/schema'
import { FormFields } from '@/components/shared/form-fields'
import { Separator } from '@/components/ui/separator'
import { useMock } from '@/mock/store'

export function RecordDialog({module,row,action,onClose,onDone}:{module:Module;row?:RecordData;action:string;onClose:()=>void;onDone?:()=>void}){
 const {update,add,remove}=useMock();const formId=useId()
 const detail=action==='查看详情'
 const editing=action==='编辑'||action===module.create
 const invite=module.id==='registration-invites'&&action===module.create
 let fields:Field[]=editing?(module.fields||[]):[]
 if(invite)fields=[{key:'batch',label:'发放批次',required:true},{key:'count',label:'生成数量（1–100）',type:'number',required:true},{key:'expires',label:'有效期',type:'date',required:true}]
 if(['驳回','下架作品','停用账号','确认结算','沙箱审核通过','删除邀请码','暂停邀请码','恢复邀请码','启用账号'].includes(action))fields=[{key:'reason',label:'操作原因 / 备注',type:'textarea',required:true}]
 if(action==='通过审核'&&module.id==='reviews')fields=[{key:'rating',label:'年龄分级',type:'select',options:['全年龄','12+','16+','18+'],required:true},{key:'reason',label:'审核备注',type:'textarea'}]
 if(action==='处理举报')fields=[{key:'result',label:'处理结论',type:'select',options:['举报成立','举报不成立'],required:true},{key:'linkedAction',label:'关联动作',type:'select',options:['仅记录结论','下架关联作品'],required:true},{key:'reason',label:'处理说明',type:'textarea',required:true}]
 if(action==='回复工单')fields=[{key:'reply',label:'回复内容',type:'textarea',required:true},{key:'status',label:'工单状态',type:'select',options:['处理中','已解决'],required:true}]
 const [initial]=useState<Record<string,string>>(()=>Object.fromEntries(fields.map(f=>[f.key,(editing?row?.[f.key]:undefined)??(f.key==='count'?'10':f.key==='expires'?'2026-12-31':f.options?.[0]||'') ])))
 const [form,setForm]=useState(initial)
 const [busy,setBusy]=useState(false)
 const [error,setError]=useState('');const [attachment,setAttachment]=useState(false)
 const dirty=JSON.stringify(initial)!==JSON.stringify(form)
 const submit=async(e:React.FormEvent)=>{e.preventDefault();if(busy)return;setError('')
  if(fields.some(f=>f.required&&!form[f.key]?.trim())){setError('请填写所有必填字段');return}
  if(fields.some(f=>f.type==='number'&&(!Number.isFinite(Number(form[f.key]))||Number(form[f.key])<0))){setError('请输入有效的非负数值');return}
  if(invite&&(!Number.isInteger(Number(form.count))||Number(form.count)<1||Number(form.count)>100)){setError('生成数量须为 1–100 的整数');return}
  if(module.id==='activities'&&form.starts>form.ends){setError('结束日期不能早于开始日期');return}
  if(module.id==='activities'&&Number(form.share)>100){setError('分成比例不能超过 100%');return}
  if(module.id==='reports'&&form.result==='举报不成立'&&form.linkedAction==='下架关联作品'){setError('举报不成立时不能下架关联作品');return}
  setBusy(true);await new Promise(r=>setTimeout(r,650))
  if(editing){if(invite){const rows=Array.from({length:Number(form.count)},()=>{const id=crypto.randomUUID();return {id,name:`DEMO-${id.slice(0,8).toUpperCase()}`,batch:form.batch,expires:form.expires,usedBy:'—',status:'未使用',tenant:'芯宇宙',date:'2026-11-16 15:00'}});add(module.id,rows)}else if(row)update(module.id,[row.id],form);else add(module.id,[{id:`DEMO-${crypto.randomUUID().slice(0,8)}`,name:form.name||'',tenant:'芯宇宙',date:'2026-11-16 15:00',status:'已启用',...form}])}
  else if(row){
   if(action==='删除邀请码')remove(module.id,row.id)
   else {const statuses:Record<string,string>={'通过审核':'已通过','驳回':'已驳回','下架作品':'已下架','停用账号':'已停用','启用账号':'正常','处理举报':'已处理','确认结算':'已结算','沙箱审核通过':'沙箱已通过','暂停邀请码':'已暂停','恢复邀请码':'未使用'}
    const patch:Record<string,string>={...form,status:statuses[action]||form.status||row.status}
    if(action==='回复工单')patch.messages=JSON.stringify([...JSON.parse(row.messages||'[]'),{role:'agent',text:form.reply,time:'刚刚'}])
    update(module.id,[row.id],patch)
    if(action==='处理举报'&&form.linkedAction==='下架关联作品')update('publications',[row.publicationId],{status:'已下架',reason:form.reason})
   }
  }
  toast.success(`${action}成功`,{description:module.id==='withdrawals'?'沙箱审核已完成':'记录已更新'})
  onClose();onDone?.()
 }
 return <GuardedDialog title={detail?`${module.title}详情`:action} description={row?`${row.name} · ${row.id}`:undefined} onClose={onClose} dirty={dirty} busy={busy} wide={module.id==='tickets'||detail} footer={!detail?<Button type="submit" form={formId} disabled={busy} variant={/驳回|删除|下架|停用/.test(action)?'destructive':'default'}>{busy?'正在保存…':editing?'保存修改':`确认${action}`}</Button>:undefined}>
 {row&&<div className="flex items-center justify-between gap-4 text-sm"><span>{row.name}</span><Badge>{row.status}</Badge></div>}
 {module.id==='tickets'&&row&&<div className="flex max-h-72 flex-col gap-4 overflow-y-auto py-2">{(JSON.parse(row.messages||'[]') as {role:string;text:string;time:string}[]).map((m,i)=><div key={i} className={`max-w-72 px-3 py-2 wrap-break-word shadow-lg ${m.role==='agent'?'self-end rounded-[16px_16px_0_16px] bg-primary/90 text-primary-foreground/75':'self-start rounded-[16px_16px_16px_0] bg-muted'}`}>{m.text}<span className="mt-1 block text-end text-xs font-light italic">{m.time}</span></div>)}</div>}
 {module.id==='tickets'&&<div><Button variant="outline" size="sm" onClick={()=>setAttachment(true)}>查看附件</Button>{attachment&&<GuardedDialog title="工单附件" onClose={()=>setAttachment(false)}><p className="text-sm text-muted-foreground">用户描述：页面提示「加载失败，请重试」。</p></GuardedDialog>}</div>}
 {detail?<><dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">{[...module.columns.filter(([key])=>key!=='name'&&key!=='status'),['id','记录编号'],['tenant','所属租户'],...(module.id==='accounts'?[['lastSeen','最近活跃']]:[]),...(module.id==='publications'?[['likes','点赞'],['collections','收藏'],['turns','对话轮次']]:[])].map(([key,label])=><div key={key} className="space-y-1"><dt className="text-muted-foreground">{label}</dt><dd className="break-words">{row?.[key]||'—'}</dd></div>)}</dl>{[...['summary','bio','description','reason']].filter(key=>row?.[key]).map(key=><section key={key} className="space-y-2 text-sm"><Separator/><h3 className="font-medium">{{summary:'作品介绍',bio:'创作者简介',description:'情况说明',reason:'处理备注'}[key]}</h3><p className="leading-relaxed text-muted-foreground">{row?.[key]}</p></section>)}</>:<form id={formId} onSubmit={submit} className="space-y-4 py-1">
 {(!fields.length||action==='确认结算'||action==='沙箱审核通过')&&<p className="text-sm text-muted-foreground">{action==='确认结算'?`本次结算 ¥${row?.amount}，结算后该记录不可重复操作。`:action==='沙箱审核通过'?'该提现申请将通过沙箱审核。':`确认对「${row?.name}」执行${action}？`}</p>}
 {action==='启用账号'&&<p className="text-sm text-muted-foreground">启用后，用户需要重新登录。</p>}
 <FormFields fields={fields} value={form} onChange={setForm} disabled={busy}/>
 {error&&<p className="text-sm text-destructive" role="alert">{error}</p>}
 </form>}
 </GuardedDialog>
}

export function availableActions(module:Module,row:RecordData){return (module.actions||[]).filter(a=>{
 if(['通过审核','驳回','沙箱审核通过'].includes(a))return row.status==='待审核'
 if(a==='下架作品')return row.status==='已发布'
 if(a==='停用账号')return row.status==='正常'
 if(a==='启用账号')return row.status==='已停用'
 if(a==='处理举报')return row.status==='待处理'
 if(a==='确认结算')return row.status==='待结算'
 if(a==='暂停邀请码')return row.status==='未使用'
 if(a==='恢复邀请码')return row.status==='已暂停'
 if(a==='删除邀请码')return row.status!=='已使用'
 return true
})}
