import { useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover,PopoverContent,PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { newTagDraft, ownTagColor, tagDraftError, tagStyle, validTagColor, withPendingTag, type TagDraft, type TagMetadata } from './tag-model';
export function PromptTags({ tags, colors }: {tags:string[];colors?:Record<string,string>}) {
  return <div className="flex flex-wrap gap-1">{tags.length?tags.map((name,index)=><span key={index} style={tagStyle(ownTagColor(colors,name))} className="inline-flex max-w-full items-center gap-1.5 break-all rounded-md border bg-muted/50 px-2 py-0.5 text-xs font-medium text-foreground"><span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-muted-foreground/50" style={{backgroundColor:ownTagColor(colors,name)}} />{name}</span>):'—'}</div>;
}
export type TagOption={name:string;color?:string};
export function TagEditor({ value, onChange, draft, onDraft, disabled,options=[],loading=false }: { options?:TagOption[];loading?:boolean;value:TagMetadata;onChange:(value:TagMetadata)=>void;draft:TagDraft;onDraft:(draft:TagDraft)=>void;disabled:boolean }) {
  const error=tagDraftError(value,draft);
  const [search,setSearch]=useState(''),[open,setOpen]=useState(false);
  function createFromSearch(){const current=withPendingTag(value,draft);onChange(current);onDraft({...newTagDraft(),name:search.trim()});setOpen(false);setSearch('');}
  function toggle(option:TagOption,checked:boolean) {
    if(error)return;
    const current=withPendingTag(value,draft);
    const tags=checked?[...current.tags.filter(name=>name!==option.name),option.name]:current.tags.filter(name=>name!==option.name);
    const colors=Object.fromEntries(Object.entries(current.tag_colors??{}).filter(([name])=>tags.includes(name)));
    if(checked&&!current.tags.includes(option.name)&&option.color)Object.defineProperty(colors,option.name,{value:option.color,enumerable:true,configurable:true,writable:true});
    onChange({tags,tag_colors:colors});onDraft(newTagDraft());
  }
  function apply() {if(error||!draft.name.trim())return;onChange(withPendingTag(value,draft));onDraft(newTagDraft());}
  function edit(index:number) {
    if(draft.index===index||error)return;
    const next=withPendingTag(value,draft);onChange(next);
    const name=next.tags[index];onDraft({index,name,color:ownTagColor(next.tag_colors,name)??''});
  }
  function remove(index:number) {
    if(error&&draft.index!==index)return;
    const next=draft.index===index?value:withPendingTag(value,draft);
    const tags=next.tags.filter((_,i)=>i!==index),colors=Object.fromEntries(Object.entries(next.tag_colors??{}).filter(([name])=>tags.includes(name)));
    onChange({tags,tag_colors:colors});onDraft(newTagDraft());
  }
  return <div className="grid min-w-0 gap-3">
    <Popover open={open} onOpenChange={next=>{setOpen(next);if(!next)setSearch('');}}><PopoverTrigger asChild><Button type="button" variant="outline" size="sm" className="justify-self-start" disabled={disabled||!!error}>选择已有标签</Button></PopoverTrigger><PopoverContent align="start" className="w-72 max-w-[calc(100vw-2rem)] p-2"><Input aria-label="搜索已有标签" placeholder="搜索已有标签" value={search} onChange={e=>setSearch(e.target.value)} className="h-8"/><div className="mt-2 grid max-h-56 gap-0.5 overflow-auto">{loading?<p role="status" className="p-2 text-sm text-muted-foreground">正在读取标签…</p>:options.filter(option=>option.name.toLocaleLowerCase().includes(search.toLocaleLowerCase())).map(option=><label key={option.name} className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-2 text-sm hover:bg-accent"><Checkbox aria-label={`选择已有标签 ${option.name}`} checked={value.tags.includes(option.name)} disabled={disabled||(!value.tags.includes(option.name)&&withPendingTag(value,draft).tags.length>=20)} onCheckedChange={checked=>toggle(option,checked===true)}/><PromptTags tags={[option.name]} colors={option.color?Object.fromEntries([[option.name,option.color]]):undefined}/></label>)}{!loading&&!options.some(option=>option.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()))&&<div className="grid gap-1 p-2"><p className="text-sm text-muted-foreground">没有匹配标签</p>{search.trim()&&<Button type="button" size="sm" variant="outline" className="h-auto justify-start whitespace-normal break-all text-start" disabled={disabled||!!error||search.trim().length>100||withPendingTag(value,draft).tags.length>=20||withPendingTag(value,draft).tags.includes(search.trim())} onClick={createFromSearch}>新增「{search.trim()}」</Button>}</div>}</div></PopoverContent></Popover>
    {!!value.tags.length&&<div aria-label="已添加标签" className="flex flex-wrap gap-1.5">{value.tags.map((name,index)=><span key={index} style={tagStyle(ownTagColor(value.tag_colors,name))} className={`inline-flex max-w-full items-center gap-1 rounded-md border bg-muted/50 py-0.5 ps-2 pe-0.5 text-xs font-medium text-foreground ${draft.index===index?'ring-1 ring-ring/40':''}`}><button type="button" disabled={disabled} className="inline-flex min-w-0 items-center gap-1.5 break-all py-0.5 text-start focus-visible:outline-2" aria-label={`编辑标签 ${name}`} onClick={()=>edit(index)}><span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-muted-foreground/50" style={{backgroundColor:ownTagColor(value.tag_colors,name)}} />{name}</button><button type="button" disabled={disabled} className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2" aria-label={`删除标签 ${name}`} onClick={()=>remove(index)}><span aria-hidden="true">×</span></button></span>)}</div>}
    <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/20 p-2"><Input aria-label="标签内容" placeholder="标签内容" maxLength={100} className="min-w-32 flex-1" disabled={disabled} value={draft.name} onChange={e=>onDraft({...draft,name:e.target.value})} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();apply();}}} /><Input type="color" aria-label="选择标签颜色" title="选择标签颜色" disabled={disabled} className="w-10 shrink-0 cursor-pointer p-1" value={validTagColor(draft.color)?draft.color:'#3B82F6'} onChange={e=>onDraft({...draft,color:e.target.value.toUpperCase()})}/><Input aria-label="标签颜色 HEX" placeholder="#RRGGBB" maxLength={7} disabled={disabled} className="w-24 shrink-0 font-mono text-xs" value={draft.color} onChange={e=>onDraft({...draft,color:e.target.value})}/><Button size="sm" type="button" variant="outline" disabled={disabled||!!error||!draft.name.trim()} onClick={apply}>{draft.index===null?'添加标签':'更新标签'}</Button>{draft.index!==null&&<Button size="sm" type="button" variant="ghost" disabled={disabled} onClick={()=>onDraft(newTagDraft())}>取消</Button>}</div>
    {error&&<p role="alert" className="text-xs text-destructive">{error}</p>}
  </div>;
}
