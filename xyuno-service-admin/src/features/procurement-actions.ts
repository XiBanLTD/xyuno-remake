import type { RecordValue } from '@/api/client'
import type { Command, Field } from './command-dialog'

export function procurementActions(module: string, row?: RecordValue, day?: string): Command[] {
  const field = (key:string,label:string,initial?:unknown):Field => ({key,label,initial,required:true})
  const form = (title:string,path:string,fields:Field[],hint?:string):Command => ({
    title,path,fields,hint,proofPath:'/procurement/operations/',payload: values => values,
  })
  if (!row) return module === 'procurement' ? [form('新建采购账户','/procurement',[
    field('id','账户编号'),field('name','名称'),
    {...field('vendor','供应商','qwen'),kind:'select',options:['qwen','deepseek','lingxin','kimi'],
      optionLabels:{kimi:'Kimi（月之暗面）',qwen:'Qwen（阿里云百炼）',deepseek:'DeepSeek（官方直连）',lingxin:'阿里灵芯（ali-lingxin 网关）'}},
    {...field('unit','结算单位','CNY'),kind:'select',options:['CNY','USD','次']},
    field('threshold','低余额阈值'),
  ])] : []
  const prefix='/procurement/'+encodeURIComponent(String(row.id))+'/'
  const today=day || new Date(Date.now()+8*3600000).toISOString().slice(0,10)
  if(module==='supplier-costs') {
    const commands=[form('导入日账单',prefix+'bills',[
      field('day','账期（北京时间 YYYY-MM-DD）',today),field('reference','供应商账单编号'),
      field('amount','该账户当日总额（'+row.unit+'）'),
    ])]
    commands.push(form('导入 CSV',prefix+'bill-import',[{key:'csv',label:'日结账单文件',kind:'csv',required:true}],
      'UTF-8 表头为 day,reference,amount。每行填写北京时间账期、厂商单据编号和该账户当日总额。'))
    if(row.vendor==='deepseek') commands.push(form('同步余额',prefix+'sync',[]))
    else commands.push(form('登记余额',prefix+'balance',[
      field('reference','供应商确认凭据编号'),field('balance','确认余量（'+row.unit+'）'),
      field('observed_at','确认时间（含时区）',new Date().toISOString()),
    ]))
    return commands
  }
  const threshold=form('修改告警阈值',prefix+'threshold',[field('threshold','低余额阈值',row.threshold)])
  threshold.payload=v=>({...v,revision:row.revision})
  const commands=[threshold]
  if(row.vendor!=='lingxin') commands.push(form('绑定供应商连接',prefix+'connections',[field('provider_id','供应商连接编号')]))
  const fields=row.vendor==='lingxin'?[{...field('model','上游模型','qwen3.7-plus'),locked:true},field('call_rate','每成功调用采购价')]:
    [field('model','实际上游模型 ID'),field('input_rate','每百万未缓存输入 Token 采购价'),field('cached_rate','每百万缓存输入 Token 采购价'),field('output_rate','每百万输出 Token 采购价')]
  commands.push(form('登记采购价',prefix+'rates',fields,'按账户结算单位计价，从保存时起对新调用生效。'))
  return commands
}
