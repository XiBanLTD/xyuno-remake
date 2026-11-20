import type { RecordData } from './schema'
export type Database = Record<string, RecordData[]>
const names = ['林间来信','月球便利店','雨落之前','风的形状','星际漫游指南','海边的旧书店','凌晨三点的电台','最后一班列车','小小宇航员','云端来客','落日备忘录','记忆收藏家']
const authors = ['南栀','宇宙来信','林小满','Moonlight','青山','阿眠','十七','白昼']
const make = (id: string, n: number, extra: (i:number)=>Record<string,string>): RecordData[] => Array.from({length:n},(_,i)=>({id:`${id.toUpperCase()}-${String(1024+i)}`, name:names[i%names.length], status:'待审核',tenant:i%4===3?'星河工作室':'芯宇宙',date:`2026-11-${String(16-Math.floor(i/3)).padStart(2,'0')} ${String(14-i%8).padStart(2,'0')}:30`,...extra(i)}))
export function seed(): Database {
 const reviews=make('work',12,i=>({author:authors[i%8],type:['互动故事','角色','世界观'][i%3],status:i<8?'待审核':i<10?'已通过':'已驳回',rating:'全年龄',summary:'在城市边缘的一间小店里，你收到了一封没有署名的信。沿着文字留下的线索，开始一段关于相遇与勇气的旅程。', opening:'「欢迎光临。」窗边的风铃轻轻响了一声。柜台后的年轻人抬起头，把一杯温热的茶推到你面前。\n\n「我想，你应该是来取那封信的。」', tags:'治愈 / 日常 / 陪伴'}))
 return {
 reviews,
 publications:make('pub',12,i=>({name:names[i%12],author:authors[i%8],type:['互动故事','角色','世界观'][i%3],status:i===10?'已下架':'已发布',views:String(12480-i*718),likes:String(864-i*32),collections:String(326-i*14),turns:String(18426-i*1200),weight:i<3?'1.5':'1.0',rating:'全年龄',summary:reviews[i].summary,tags:reviews[i].tags})),
 creators:make('creator',10,i=>({name:authors[i%8],category:['故事创作','角色设计','世界观构建'][i%3],works:String(3+i*2),bio:'专注互动叙事与人物创作，希望用故事连接更多有趣的人。',status:i<5?'待审核':'已通过'})),
 reports:make('report',9,i=>({name:names[i%12],publicationId:`PUB-${1024+i}`,author:authors[(i+3)%8],category:['内容不适宜','涉嫌侵权','垃圾信息'][i%3],description:'用户反馈此作品存在需要核实的内容，请查看关联作品并处理。',status:i<5?'待处理':'已处理'})),
 accounts:make('user',24,i=>({name:authors[i%8]+(i>7?` ${i}`:''),account:`demo_${10086+i}`,source:['内测邀请','小红书','创作者推荐'][i%3],xhs:i%3===1?`xhs_demo_${i}`:'未补录',status:i%7===6?'已停用':'正常',lastSeen:'2026-11-16 13:42'})),
 tickets:make('ticket',9,i=>({name:['会员权益没有到账','如何修改已发布作品','对话记录加载失败','邀请码无法使用'][i%4],author:authors[i%8],category:['会员与支付','内容创作','功能问题','账号问题'][i%4],status:i<4?'待回复':i<7?'处理中':'已解决',messages:JSON.stringify([{role:'user',text:'你好，我遇到了这个问题，可以帮我看看吗？',time:'11-16 10:24'},{role:'agent',text:'您好，已经收到反馈，正在为您核实。',time:'11-16 10:28'}])})),
 catalog:make('sku',6,i=>({name:['月度会员','年度会员','100 积分包','500 积分包','星空主题','创作者会员'][i],type:['会员','会员','积分包','积分包','装扮','会员'][i],price:['29.00','199.00','10.00','45.00','6.00','59.00'][i],benefit:['每月 300 积分、专属会员标识','每月 500 积分、年度专属权益','100 通用积分','500 通用积分','个人主页星空主题','创作加速、每月 800 积分'][i],status:i===4?'已停用':'已启用'})),
 activities:make('act',5,i=>({name:['冬日故事征集','新星创作者计划','邀请好友探索宇宙','周末灵感挑战','秋日漫游'][i],starts:'2026-11-01',ends:'2026-11-30',eligibility:'已通过审核的创作者',reward:'500 积分 + 首页推荐',share:'15',status:i<3?'进行中':i===3?'草稿':'已结束'})),
 participations:make('join',9,i=>({name:authors[i%8],activity:['冬日故事征集','新星创作者计划'][i%2],channel:['小红书','社区分享','个人主页'][i%3],status:i<5?'待审核':'已通过'})),
 earnings:make('earn',9,i=>({name:authors[i%8],activity:['活动分成','作品收益'][i%2],amount:['128.60','256.00','89.50','1024.00'][i%4],period:'2026-11-01 ~ 2026-11-15',status:i<5?'待结算':'已结算'})),
 withdrawals:make('wd',8,i=>({name:authors[i%8],amount:['100.00','200.00','50.00'][i%3],method:'模拟收款账户',status:i<4?'待审核':i<6?'沙箱已通过':'已驳回'})),
 prices:make('price',5,i=>({name:['标准对话模型','高质量创作模型','轻量对话模型','语音合成','图像生成'][i],unit:i<3?'积分 / 千 tokens':'积分 / 次',input:['0.500000','2.000000','0.100000','1.000000','5.000000'][i],output:['1.000000','4.000000','0.200000','0.000000','0.000000'][i],status:'已启用'})),
 billing:make('bill',21,i=>({name:`demo_${10086+i%8}`,model:['标准对话模型','高质量创作模型','语音合成'][i%3],usage:i%3===2?'1 次':`${1234+i*72} tokens`,credits:['0.123456','2.580000','1.000000'][i%3],status:'已入账'})),
 'invite-policy':make('policy',2,i=>({name:['默认邀请奖励','创作者邀请奖励'][i],inviter:i?'100':'50',invitee:'30',limit:'10',status:'已启用'})),
 'registration-invites':make('invite',17,i=>({name:`DEMO-BETA-${String(i+123456)}`,batch:i<8?'冬日内测 · 第一批':'创作者邀请 · 第二批',usedBy:i%3===0?authors[i%8]:'—',expires:'2026-12-31',status:i%3===0?'已使用':i%5===0?'已暂停':'未使用'})),
 }
}
