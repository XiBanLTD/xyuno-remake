import { legacyAuth } from "@/api/session";
export type Module={id:string;title:string;group:string;description:string;path:string;collection:string;columns:[key:string,label:string,align?:"end"][];root?:boolean;technical?:boolean;note?:string}
export const modules:Module[]=[
{id:'model-catalog',title:'模型发布管理',group:'资源管理',description:'管理 Platform 模型草稿、授权与发布版本。',path:'/model-catalog',collection:'items',columns:[],root:true},
{id:'overview',title:'工作台',group:'工作空间',description:'管理身份、资源快照与控制平台接入状态。',path:'/bootstrap',collection:'',columns:[]},
{id:'dashboard',title:'数据看板',group:'工作空间',description:'授权与资源数据',path:'/bootstrap',collection:'',columns:[],root:true},
{id:'dealers',title:'代理商与权益',group:'租户与访问',description:'管理代理商账号、有效期与并发权益。SK 数量与请求额度不限。',path:'/access',collection:'accounts',columns:[['name','代理商'],['id','账号编号'],['role','角色'],['disabled','已停用'],['plan','权益']],note:'管理口令与用户 SK 分开管理。轮换口令会撤销旧管理凭据。'},
{id:'applications',title:'代理商应用',group:'租户与访问',description:'管理平台 APP、提示词与配置版本。保存和上游同步是两个独立阶段。',path:'/access',collection:'applications',columns:[['name','应用名称'],['id','APP ID'],['dealer_id','所属代理商'],['version','配置版本','end'],['disabled','已停用'],['sync_status','同步状态']]},
{id:'devices',title:'SK 管理',group:'租户与访问',description:'查看 SK 归属与应用绑定。已有 SK 不可修改或重发。',path:'/access',collection:'devices',columns:[['name','设备名称'],['id','设备编号'],['app_id','关联应用'],['assignment_version','绑定版本','end'],['disabled','已停用']]},
{id:'admin-users',title:'管理员账号',group:'租户与访问',description:'管理登录资料、密码设置和会话。',path:'/admin-users',collection:'items',columns:[]},
{id:'upstream',title:'上游应用',group:'资源管理',description:'查看平台母应用、云端子应用及本地草稿。',path:'/apps',collection:'items',columns:[['name','应用名称'],['ai_app_code','上游 APP'],['configured_device_count','配置设备','end'],['accessible_device_count','云端可访问','end'],['sync_state','同步状态']],root:true,note:'目录不完整不代表资源不存在。资源创建、更新和同步执行需由已接通的底层 HTTP 能力承接。'},
{id:'licenses',title:'License 与 SN',group:'资源管理',description:'查看设备授权与绑定快照，核对激活状态。',path:'/licenses',collection:'items',columns:[['sn','SN'],['status','授权状态'],['biz_status','业务状态'],['binding_matches','绑定一致'],['formal_expired_time','到期时间']],root:true,note:'仅展示服务端脱敏快照，不下发 License Key。页面刷新不会触发上游同步。'},
{id:'voices',title:'音色目录',group:'资源管理',description:'公共音色、代理商自有音色与注册状态。',path:'/voices',collection:'voices',columns:[['name','音色名称'],['code','音色编号'],['shared','公共音色'],['can_delete','允许删除']],note:'音色执行接口尚待接通；本页面不在浏览器或控制平台实现克隆、试听及转码。'},
{id:'bindings',root:true,title:'音色绑定',group:'资源管理',description:'核对专属资源绑定和待确认结果。',path:'/voices/bindings',collection:'items',columns:[['id','绑定编号'],['device_id','设备'],['voice','音色'],['status','状态']]},
{id:'service-connections',title:'服务间通信',group:'技术管理',description:'配置 Admin 与 Client 的服务连接。',path:'/service-connections',collection:'items',columns:[],root:true},
{id:'providers',title:'模型供应商',group:'技术管理',description:'查看供应商配置与接入状态，密钥不在列表中展示。',path:'/providers',collection:'providers',columns:[['name','供应商'],['id','编号'],['base_url','服务地址'],['concurrency_limit','并发上限','end'],['enabled','启用状态']],technical:true,root:true},
{id:'models',title:'模型目录',group:'技术管理',description:'管理模型目录、供应商归属及可用范围。',path:'/models',collection:'models',columns:[['upstream_model','上游模型'],['id','编号'],['provider_id','供应商'],['enabled','启用状态']],technical:true,root:true},
{id:'capabilities',title:'能力控制',group:'技术管理',description:'查看业务能力开关与当前配置版本。',path:'/capabilities',collection:'capabilities',columns:[['capability_id','能力'],['tenant_id','租户'],['state','状态'],['enabled','启用状态'],['revision','版本','end']],technical:true},
{id:'procurement',title:'采购账户',group:'技术管理',description:'绑定账户下的供应商连接，维护采购价格和低余额阈值。',path:'/procurement',collection:'items',columns:[['name','名称'],['id','账户编号'],['vendor','供应商'],['unit','结算单位'],['threshold','低余额阈值','end'],['connections','已绑定连接']],root:true,technical:true},
{id:'supplier-costs',title:'余额与成本',group:'技术管理',description:'余额显示最近确认值。成本按北京时间账期汇总；差异为厂商账单减去预估成本，有待核对调用时暂缓计算。',path:'/supplier-costs',collection:'items',columns:[['name','采购账户'],['unit','单位'],['balance','最近余额','end'],['observed_at','余额确认时间'],['freshness','余额状态'],['alert','余额告警'],['estimate','已估成本','end'],['unpriced','待核对调用','end'],['billed','当日账单','end'],['difference','差异','end']],root:true,technical:true},
{id:'tasks',title:'任务管理',group:'技术管理',description:'查看任务状态。取消受理不代表底层执行已经终止。',path:'/tasks',collection:'tasks',columns:[['id','任务编号'],['kind','类型'],['task_status','状态'],['created_at','创建时间']],technical:true},
{id:'actions',title:'动作记录',group:'技术管理',description:'检查动作、幂等记录和执行结果。',path:'/actions',collection:'actions',columns:[['action_id','动作编号'],['action','动作'],['status','状态'],['created_at','创建时间']],technical:true},
{id:'sync',title:'同步任务',group:'检查与审计',description:'通过原同步任务编号查询状态。受理成功不代表上游已完成。',path:'/sync',collection:'items',columns:[['id','任务编号'],['state','状态'],['message','进度说明']]},
{id:'audit',title:'审计记录',group:'检查与审计',description:'追踪管理变更、操作结果与待核实记录。',path:'/audit',collection:'items',columns:[['created_at','发生时间'],['action','动作'],['actor_id','操作人'],['status','结果']]},
{id:'database',title:'数据库检查',group:'检查与审计',description:'只读查看服务端允许的数据表和脱敏字段。',path:'/developer/database',collection:'rows',columns:[],root:true,note:'只允许服务端白名单查询，不提供 SQL 编辑器或数据库写入入口。'},
{id:'guide',title:'接入与边界',group:'检查与审计',description:'控制平台负责配置、身份和业务状态，通过 HTTP 对接执行能力。',path:'/developer/guide',collection:'',columns:[],root:true}
]
export const statuses:Record<string,string>={queued:'排队中',cancelled:'已取消',expired:'已到期',running:'进行中',completed:'已完成',failed:'失败',uncertain:'待核实',pending:'待同步',synced:'已同步',syncing:'同步中',bound:'已绑定',activated:'已激活',unbound:'未绑定',unknown:'未同步',available:'可用',true:'是',false:'否',superadmin:'超级管理员',dealer:'代理商'}

export function canAccessModule(module: Module, preview: boolean, role?: "superadmin" | "dealer") {
  if (["service-connections", "model-catalog"].includes(module.id)) return !legacyAuth && !preview && role === "superadmin";
  return !module.root || preview || role === "superadmin";
}
