import '../styles/discussion.css';
import UserBadges from '../../../../packages/web-shared/src/UserBadges.vue';
import {UserRound,Heart,ChevronLeft} from '@lucide/vue';


import {defineComponent,h,nextTick,onBeforeUnmount,onMounted,ref,useId,Teleport} from 'vue';
import type {PropType} from 'vue';

import {combineAbortSignals} from '../../../../packages/web-shared/src/services/abort-signals';

type RequestAsset = (path:string, init?:RequestInit)=>Promise<Response>;
type PublicCommentExcerpt = {comment_id:string;nickname:string;body:string;truncated:boolean};
const workCommentTextLimit = 2000;
type Comment = {
  badges?:{name:string;icon:string;color:string}[];
  is_author:boolean;is_creator:boolean;avatar?:string;created_at:string;liked:boolean;like_count:number;comment_id:string;account_id:string;nickname:string;body:string;status:string;replies:number;
  parent_excerpt?:PublicCommentExcerpt|null;parent_id:string|null;mentioned_nickname:string|null;can_delete:boolean;
};
type Page = {total:number;items:Comment[];next_cursor:string|null};

class MissingComment extends Error {}

export const Discussion=defineComponent({
  emits:['count'],
  props:{viewerAccountId:String,focusId:String,work:{type:String,required:true},request:{type:Function as PropType<RequestAsset>,required:true}},
  setup(props,{emit}) {
    const root='/api/v1/community/works/'+props.work+'/comments';
    const page=ref<Page>({total:0,items:[],next_cursor:null});
    const threads=ref<Record<string,Page>>({});
    const focused=ref<Comment>();
    const selectedRow=ref<HTMLElement>();
    const sort=ref('latest');
    const body=ref('');
    const reply=ref<Comment>();
    const mention=ref<Comment>();
    const busy=ref(false);
    const loaded=ref(false);
    const deletedPendingRefresh=ref(false);
    const input=ref<HTMLInputElement>();
    const controller=new AbortController();
    onBeforeUnmount(()=>controller.abort());
    const error=ref('');
    const sendingKey=ref('');
    const preview=ref<HTMLElement>();
    const previewHeight=ref<number>();
    const allComments=ref(false);
    const allDialog=ref<HTMLDialogElement>();
    const allButton=ref<HTMLButtonElement>();
    const allTitleId=useId();
    let scrollPositions:Array<{element:Element;top:number;left:number}>=[];
    async function showAll() {
      if (allComments.value) return;
      const ancestors=new Set<Element>();
      if (document.scrollingElement) ancestors.add(document.scrollingElement);
      for(let element=preview.value?.parentElement;element;element=element.parentElement) ancestors.add(element);
      scrollPositions=[...ancestors].map(element=>({element,top:element.scrollTop,left:element.scrollLeft}));
      previewHeight.value=preview.value?.getBoundingClientRect().height;
      allComments.value=true;
      await nextTick();
      allDialog.value?.showModal();
    }
    async function closeAll() {
      allDialog.value?.close();
      allComments.value=false;
      await nextTick();
      for(const {element,top,left} of scrollPositions) element.scrollTo({top,left,behavior:'instant'});
      allButton.value?.focus({preventScroll:true});
    }
    function back(event:Event) {
      if (event.defaultPrevented || !allDialog.value?.open) return;
      const top=[...document.querySelectorAll('dialog[open]:not([inert]),[aria-modal="true"]:not([inert])')].at(-1);
      if (top!==allDialog.value) return;
      event.preventDefault();void closeAll();
    }
    onMounted(()=>window.addEventListener('xyuno-system-back',back));
    onBeforeUnmount(()=>{window.removeEventListener('xyuno-system-back',back);allDialog.value?.close();});
    async function call<T>(path:string,init?:RequestInit):Promise<T> {
      const request=combineAbortSignals([controller.signal,AbortSignal.timeout(15000)]);
      try {
        const response=await props.request(path,{...init,signal:request.signal});
        const result=await response.json();
        if (response.status===404 && path.startsWith(root+'?focus=')) throw new MissingComment('这条评论暂时无法查看。');
        if (!response.ok) throw new Error(result.message??result.error?.message??result.code??'读取讨论失败');
        return result;
      } finally {
        request.dispose();
      }
    }
    function readPage(parent?:string,cursor?:string|null) {
      const query=new URLSearchParams({sort:sort.value});
      if (parent) query.set('parent',parent);
      if (cursor) query.set('cursor',cursor);
      return call<Page>(root+'?'+query);
    }
    async function resolveTarget(id:string) {
      try {
        return (await call<Page>(root+'?focus='+encodeURIComponent(id))).items[0];
      } catch (reason) {
        if (reason instanceof MissingComment) return undefined;
        throw reason;
      }
    }
    // Focus, reply and mention may point to the same row or to different pages.
    async function refreshTargets(result:Page,expanded:Record<string,Page>,parent?:string) {
      const rows=new Map(result.items.map(item=>[item.comment_id,item]));
      for (const thread of Object.values(expanded)) {
        for (const item of thread.items) rows.set(item.comment_id,item);
      }
      const targets=[focused,reply,mention].filter(target=>target.value && (!parent || target.value.parent_id===parent));
      // A missing row may be on a later page. Only an empty discussion or a 404 proves it is gone.
      const missing=new Set<string>();
      for (const {value} of targets) {
        if (value && result.total && !rows.has(value.comment_id)) missing.add(value.comment_id);
      }
      await Promise.all([...missing].map(async id=>{
        const item=await resolveTarget(id);
        if (item) rows.set(id,item);
      }));
      for (const target of targets) {
        if (!target.value) continue;
        target.value=rows.get(target.value.comment_id);
        if (!target.value && target!==focused) sendingKey.value='';
      }
    }
    async function refresh(openParent?:string) {
      const result=await readPage();
      // Only re-read expanded threads on the refreshed page, never the full discussion.
      const expanded:Record<string,Page>={};
      const parents=new Set(result.items.filter(item=>item.replies && threads.value[item.comment_id]).map(item=>item.comment_id));
      if (openParent) parents.add(openParent);
      const focus=focused.value;
      if (focus && !focus.parent_id && threads.value[focus.comment_id] && result.next_cursor) parents.add(focus.comment_id);
      await Promise.all([...parents].map(async id=>{
        const thread=await readPage(id);
        if (thread.items.length) expanded[id]=thread;
      }));
      await refreshTargets(result,expanded);
      page.value=result;
      threads.value=expanded;
      loaded.value=true;
      deletedPendingRefresh.value=false;
      emit('count',result.total);
    }
    async function load(parent?:string,more=false) {
      const current=parent?threads.value[parent]:page.value;
      const result=await readPage(parent,more?current?.next_cursor:null);
      if (more) result.items=[...new Map([...(current?.items??[]),...result.items].map(item=>[item.comment_id,item])).values()];
      if (parent) {
        if (!more) await refreshTargets(result,{},parent);
        threads.value[parent]=result;
      } else {
        page.value=result;
        emit('count',result.total);
      }
    }
    // Acknowledged deletes are final even if the following GET cannot complete.
    function removeConfirmed(item:Comment) {
      const id=item.comment_id;
      for (const target of [focused,reply,mention]) {
        if (target.value?.comment_id!==id && target.value?.parent_id!==id) continue;
        target.value=undefined;
        if (target!==focused) sendingKey.value='';
      }
      if (item.parent_id) {
        const thread=threads.value[item.parent_id];
        if (thread) thread.items=thread.items.filter(row=>row.comment_id!==id);
        const parent=page.value.items.find(row=>row.comment_id===item.parent_id);
        for (const row of new Set([parent,focused.value])) {
          if (row?.comment_id===item.parent_id) row.replies=Math.max(0,row.replies-1);
        }
      } else {
        page.value.items=page.value.items.filter(row=>row.comment_id!==id);
        delete threads.value[id];
      }
      deletedPendingRefresh.value=true;
    }
    async function deleteComment(item:Comment) {
      if (!confirm('删除这条评论？')) return;
      const result=await call<{deleted:boolean}>(root+'/'+item.comment_id,{method:'DELETE'});
      if (result.deleted!==true) throw new Error('未确认删除结果，请刷新评论后查看。');
      removeConfirmed(item);
      await refreshAfterDelete();
    }
    async function refreshAfterDelete() {
      try {
        await refresh();
      } catch (cause) {
        throw new Error('评论已删除，列表和数量待刷新。',{cause});
      }
    }
    function run(action:()=>Promise<void>) {
      if (busy.value) return;
      busy.value=true;error.value='';
      void action().catch(reason=>{if (controller.signal.aborted) return;error.value=reason instanceof Error?reason.message:'操作失败';}).finally(()=>{busy.value=false;});
    }
    function submit() {
      if (!body.value.trim() || body.value.length>workCommentTextLimit) return;
      run(async()=>{
        sendingKey.value ||= crypto.randomUUID();
        const parent=reply.value?.parent_id ?? reply.value?.comment_id;
        await call(root,{method:'POST',headers:{'content-type':'application/json','idempotency-key':sendingKey.value},
          body:JSON.stringify({text:body.value,parent_id:parent,mentioned_account_id:mention.value?.account_id})});
        body.value='';reply.value=undefined;mention.value=undefined;sendingKey.value='';
        await refresh(parent);
      });
    }
    function commentTime(value:string) {
      const at=new Date(value),age=Math.max(0,Date.now()-at.getTime());
      if (!Number.isFinite(age)) return '';
      if (age<60000) return '刚刚';
      if (age<3600000) return Math.floor(age/60000)+' 分钟前';
      if (age<86400000) return Math.floor(age/3600000)+' 小时前';
      if (age<604800000) return Math.floor(age/86400000)+' 天前';
      return new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(at);
    }
    const button=(label:string,action:()=>void,className='')=>h('button',{type:'button',class:['quiet work-discussion__control',className],onClick:action,disabled:busy.value},label);
    const row=(item:Comment,parent?:Comment):ReturnType<typeof h>=>h('li',{key:item.comment_id,class:['work-comment',{'work-comment--reply':Boolean(parent),'comment-focused':item.comment_id===props.focusId}],
      ...(item.comment_id===props.focusId?{ref:selectedRow,tabindex:-1}:{})},[
      h('span',{class:'work-comment__avatar'},[
        h('span',{'aria-hidden':'true'},Array.from(item.nickname||'玩家')[0]),
        item.avatar && /^(data:image\/|blob:|https?:\/\/|\/)/i.test(item.avatar)?h('img',{src:item.avatar,alt:'',width:32,height:32,referrerpolicy:'no-referrer'}):null,
      ]),
      h('div',{class:'work-comment__main'},[
        h('div',{class:'work-comment__identity'},[
          h('strong',item.nickname),
          props.viewerAccountId&&props.viewerAccountId===item.account_id?h('span',{class:'badge work-comment__badge--me'},'我'):null,
          item.is_author?h('span',{class:'badge'},'作者'):null,
          h(UserBadges,{items:item.badges}),
          item.status!=='approved'?h('span',{class:'badge work-comment__status'},item.status==='pending'?'待公开':'未公开'):null,
        ]),
        h('p',{class:'work-comment__body'},[item.mentioned_nickname?(item.parent_id?'回复 @':'@')+item.mentioned_nickname+'：':'',item.body]),
        item.parent_excerpt?h('blockquote',{class:'work-comment__quote'},[h('small','原评论 · '+item.parent_excerpt.nickname),h('p',item.parent_excerpt.body+(item.parent_excerpt.truncated?'…':''))]):null,
        h('div',{class:'work-comment__meta'},[
          h('time',{datetime:item.created_at,title:new Date(item.created_at).toLocaleString('zh-CN')},commentTime(item.created_at)),
          item.status==='approved'?h('button',{type:'button',class:['quiet work-discussion__control work-comment__like',{'is-liked':item.liked}],disabled:busy.value,'aria-label':(item.liked?'取消赞':'赞')+' '+item.like_count,onClick:()=>run(async()=>{
            Object.assign(item,await call(root+'/'+item.comment_id+'/like',{method:item.liked?'DELETE':'POST'}));
          })},[h(Heart,{size:12,'aria-hidden':'true'}),'赞 ',String(item.like_count)]):null,
          item.status==='approved'?button('回复',()=>{reply.value=item;mention.value=item;sendingKey.value='';input.value?.focus();}):null,
          item.status==='approved'?button('提及 '+item.nickname,()=>{mention.value=item;sendingKey.value='';input.value?.focus();}):null,
          item.can_delete?button('删除评论',()=>run(()=>deleteComment(item)),'work-comment__delete'):null,
        ]),
        item.replies>0?button(threads.value[item.comment_id]?'收起回复':'展开 '+item.replies+' 条回复',()=>{
          if (threads.value[item.comment_id]) delete threads.value[item.comment_id];
          else run(()=>load(item.comment_id));
        }):null,
        threads.value[item.comment_id]?h('div',{class:'work-comment__replies'},[
          h('ul',threads.value[item.comment_id].items.map(child=>row(child,item))),
          !deletedPendingRefresh.value && threads.value[item.comment_id].next_cursor?button('更多回复',()=>run(()=>load(item.comment_id,true))):null,
        ]):null,
      ]),
    ]);
    onMounted(()=>run(async()=>{
      await refresh();
      if (!props.focusId) return;
      const result=await call<Page>(root+'?focus='+encodeURIComponent(props.focusId));
      focused.value=result.items[0];
      await nextTick();
      selectedRow.value?.focus({preventScroll:true});
      selectedRow.value?.scrollIntoView({block:'center'});
    }));
    const visibleRoots=(all:boolean)=>all?page.value.items:page.value.items.slice(0,4);
    const count=()=>loaded.value?h('span',{class:'muted'},deletedPendingRefresh.value?'待刷新':page.value.total+' 条'):null;
    const content=(all:boolean)=>[
      all?h('header',{class:'work-discussion-all__heading'},[
        h('button',{type:'button',class:'icon-button','aria-label':'返回角色详情',onClick:()=>void closeAll()},[h(ChevronLeft,{size:20,'aria-hidden':'true'})]),
        h('h2',{id:allTitleId},'全部评论'),count(),
      ]):h('header',{class:'work-discussion__heading'},[h('h3','社区讨论'),count()]),
      h('p',{class:'muted work-discussion__description'},'围绕角色调校、世界观和互动方式继续扩展。'),
      reply.value||mention.value?h('aside',{class:'work-comment__quote work-discussion__reply-target'},[
        h('div',[reply.value?'回复 '+reply.value.nickname:'@'+mention.value?.nickname,button('取消',()=>{reply.value=undefined;mention.value=undefined;sendingKey.value='';})]),
        reply.value?h('p',reply.value.body):null,
      ]):null,
      h('form',{class:'work-discussion__composer',onSubmit:(event:Event)=>{event.preventDefault();submit();}},[
        h('div',{class:'work-discussion__compose-row'},[
          h('span',{class:'work-comment__avatar','aria-hidden':'true'},[h(UserRound,{size:16})]),
          h('label',{class:'work-discussion__input'},[h('input',{type:'text',placeholder:'写下你的评论','aria-label':'写下你的评论',ref:input,value:body.value,maxlength:workCommentTextLimit,disabled:busy.value,onInput:(event:Event)=>{
            body.value=(event.target as HTMLInputElement).value;sendingKey.value='';
          }})]),
          h('button',{class:'button primary',disabled:busy.value||!body.value.trim()||body.value.length>workCommentTextLimit},'发送'),
        ]),
      ]),
      error.value?h('p',{role:'alert'},error.value):null,
      deletedPendingRefresh.value && !busy.value?button('刷新评论',()=>run(refreshAfterDelete)):null,
      !loaded.value&&busy.value?h('p',{role:'status'},'正在加载评论…'):null,
      loaded.value&&page.value.total===0?h('p',{class:'muted'},'还没有评论，来发表第一条吧。'):null,
      focused.value && !visibleRoots(all).some(item=>item.comment_id===focused.value?.comment_id) &&
        !Object.entries(threads.value).some(([parent,thread])=>visibleRoots(all).some(item=>item.comment_id===parent)&&thread.items.some(item=>item.comment_id===focused.value?.comment_id))
        ? h('aside',{'aria-label':'通知关联的评论'},[h('ul',[row(focused.value)])]):null,
      h('ul',{class:'work-discussion__list'},visibleRoots(all).map(item=>row(item))),
      deletedPendingRefresh.value?null:all?(page.value.next_cursor?button('更多评论',()=>run(()=>load(undefined,true))):null):
        page.value.total>4||page.value.next_cursor?h('button',{type:'button',ref:allButton,class:'button quiet work-discussion__all',onClick:()=>void showAll()},'查看全部 '+page.value.total+' 条'):null,
    ];
    return ()=>h('section',{ref:preview,class:'work-discussion',style:allComments.value?{height:previewHeight.value+'px'}:undefined,'aria-label':'作品讨论'},[
      ...(allComments.value?[]:content(false)),
      allComments.value?h(Teleport,{to:'body'},[
        h('dialog',{ref:allDialog,class:'work-discussion work-discussion-all','aria-labelledby':allTitleId,onCancel:(event:Event)=>{event.preventDefault();void closeAll();}},[
          h('div',{class:'work-discussion-all__content'},content(true)),
        ]),
      ]):null,
    ]);
  },
});
