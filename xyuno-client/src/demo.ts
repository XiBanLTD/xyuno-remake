import { useSyncExternalStore } from 'react'

export interface User {
  id: string; email: string; name: string; bio: string; avatar: string
  personas: {id: string; name: string; description: string}[]
  profileFacts: {id:string;text:string;status:'pending'|'confirmed'|'disabled'}[]
  preferences: {theme: string; allowProfile: boolean; extractProfile?: boolean}
}
export type Kind = 'character' | 'story'
export interface Extra {
  tags:string[]; cover:string; opening:string; personality:string; scene:string
  chapters:{id:string;title:string;body:string}[]; cast:string[]
}
export interface Content { extras?:Extra; title: string; summary: string; body: string; kind: Kind }
export interface Work extends Content {
  id: string; owner: string; revision: number; state: '草稿' | '待审核'
  submission?: Content
}
export interface Publication extends Content {id: string; author: string; cover: string; tag: string}
const samples: Publication[] = [
  {id:'demo-train',kind:'story',title:'逃生：雪夜列车',author:'林间来信',summary:'末班列车驶入风雪，下一站由你决定。',body:'雪落在车窗上，车厢尽头忽然亮起了一盏灯。',cover:'train',tag:'悬疑'},
  {id:'demo-changsheng',kind:'character',title:'落霞渡的船夫',author:'山野',summary:'一位只在落日时分渡人的船夫。',body:'握着竹篙的老人回过头，问你要去哪里。',cover:'changsheng',tag:'仙侠'},
  {id:'demo-hogwarts',kind:'story',title:'城堡里的新学期',author:'纸上星球',summary:'从礼堂的一封来信开始，探索城堡里的秘密。',body:'新学期的第一个清晨，一只猫头鹰落在了窗台。',cover:'hogwarts',tag:'奇幻'},
  {id:'demo-letter',kind:'character',title:'夜班邮差',author:'纸上星球',summary:'她记得小镇里每一个门牌。',body:'你收到了一封没有寄件人的信。',cover:'train',tag:'悬疑'},
  {id:'demo-forest',kind:'story',title:'山中旧友',author:'山野',summary:'跟随铃声寻访山中的故人。',body:'林子深处的小屋亮起了灯。',cover:'changsheng',tag:'仙侠'},
]
const demoEmail = 'demo@example.com'
const key = 'xyuno-client:react-demo:v1'
interface Account {user: User; digest: string; favorites: string[]}
interface State { accounts: Account[]; active: string | null; works: Work[] }
function newUser(email: string, name: string): User {
  return {id: crypto.randomUUID(), email,name,bio:'',avatar:'',personas:[],profileFacts:[],preferences:{theme:'system',allowProfile:false}}
}
function seed(): State {
  const user = newUser(demoEmail,'星际旅人')
  user.profileFacts=[{id:'sample-fact',text:'喜欢探索互动故事。',status:'pending'}]
  return {accounts:[{user,digest:'24dbecef4fa87502a03d4912d6bf0b2e2b4b1df4285d31f86c6f53a6497c4e2a',favorites:[]}],active:null,works:[]}
}
function read(): State {
  const raw = localStorage.getItem(key)
  return raw ? JSON.parse(raw) : seed()
}
let state = read()
const listeners = new Set<()=>void>()
function commit(next: State) {
  localStorage.setItem(key,JSON.stringify(next))
  state = next
  listeners.forEach(fn=>fn())
}
window.addEventListener('storage', event => {
  if(event.key !== key && event.key !== null) return
  state = read()
  listeners.forEach(fn=>fn())
})
function current() {
  const account = state.accounts.find(a=>a.user.id===state.active)
  if(!account) throw new Error('请先登录演示账号。')
  return account
}
function updateAccount(next: Account) {
  commit({...state,accounts:state.accounts.map(a=>a.user.id===next.user.id?next:a)})
}
async function hash(email: string,password: string) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(email+'\n'+password))
  return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('')
}
const normalize=(email:string)=>email.trim().toLowerCase()
const actions = {
  async login(email:string,password:string) {
    email=normalize(email)
    const digest=await hash(email,password)
    const a=state.accounts.find(a=>a.user.email===email && a.digest===digest)
    if(!a) throw new Error('演示邮箱或口令不正确。')
    commit({...state,active:a.user.id})
  },
  async register(email:string,password:string,name:string) {
    email=normalize(email)
    if(!name.trim()||!/^\S+@\S+\.\S+$/.test(email)||password.length<8) throw new Error('请填写昵称、有效邮箱及至少八位的演示口令。')
    const digest=await hash(email,password)
    if(state.accounts.some(a=>a.user.email===email)) throw new Error('该演示邮箱已注册。')
    const user=newUser(email,name.trim())
    commit({...state,accounts:[...state.accounts,{user,digest,favorites:[]}],active:user.id})
  },
  async resetPassword(email:string,password:string) {
    email=normalize(email)
    if(password.length<8) throw new Error('演示口令至少八位。')
    const digest=await hash(email,password)
    const a=state.accounts.find(a=>a.user.email===email)
    if(!a) throw new Error('没有找到该演示账号。')
    updateAccount({...a,digest})
  },
  updateUser(patch: Partial<Pick<User,'name'|'bio'|'avatar'|'personas'|'profileFacts'|'preferences'>>) {
    const a=current()
    updateAccount({...a,user:{...a.user,...patch}})
  },
  reset(){commit(seed())},
  logout(){commit({...state,active:null})},
  favorite(id:string) {
    const a=current()
    updateAccount({...a,favorites:a.favorites.includes(id)?a.favorites.filter(i=>i!==id):[...a.favorites,id]})
  },
  save(content:Content, original?:Work) {
    const a=current()
    if(!content.title.trim())throw new Error('请填写作品名称。')
    if(original){
      const row=state.works.find(w=>w.id===original.id && w.owner===a.user.id)
      if(!row||row.revision!==original.revision||row.state!=='草稿')throw new Error('作品状态已变化，请关闭后重新打开。')
      commit({...state,works:state.works.map(w=>w===row?{...row,...content,revision:row.revision+1}:w)})
    }else{
      const row:Work={...content,id:crypto.randomUUID(),owner:a.user.id,revision:1,state:'草稿'}
      commit({...state,works:[row,...state.works]})
    }
  },
  remove(original:Work){
    const account=current()
    const row=state.works.find(w=>w.id===original.id&&w.owner===account.user.id)
    if(!row||row.revision!==original.revision||row.state!=='草稿')throw new Error('作品已变化，不能删除。')
    commit({...state,works:state.works.filter(w=>w!==row)})
  },
  changeReview(original:Work) {
    const a=current()
    const row=state.works.find(w=>w.id===original.id && w.owner===a.user.id)
    if(!row||row.revision!==original.revision)throw new Error('作品状态已变化，请重新选择。')
    const submit=row.state==='草稿'
    if(submit && (!row.summary.trim()||!row.body.trim()))throw new Error('送审前请填写简介和正文。')
    const {title,summary,body,kind,extras}=row
    commit({...state,works:state.works.map(w=>w===row?{...w,state:submit?'待审核':'草稿',submission:submit?{title,summary,body,kind,extras:structuredClone(extras)}:undefined,revision:w.revision+1}:w)})
  },
}
function subscribe(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn)}}
export function useDemo() {
  const snapshot=useSyncExternalStore(subscribe,()=>state)
  const a=snapshot.accounts.find(a=>a.user.id===snapshot.active)
  return {...actions,user:a?.user??null,works:snapshot.works.filter(w=>w.owner===a?.user.id),publications:samples,favorites:a?.favorites??[]}
}
export type DemoStore = ReturnType<typeof useDemo>
