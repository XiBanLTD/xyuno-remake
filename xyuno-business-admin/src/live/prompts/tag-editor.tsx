import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { newTagDraft, ownTagColor, tagDraftError, tagStyle, validTagColor, withPendingTag, type TagDraft, type TagMetadata } from './tag-model';
export function PromptTags({ tags, colors }: {tags:string[];colors?:Record<string,string>}) {
  return <div className="flex flex-wrap gap-1">{tags.length?tags.map((name,index)=><span key={index} style={tagStyle(ownTagColor(colors,name))} className="inline-flex max-w-full items-center break-all rounded-md bg-muted px-2 py-1 text-xs text-foreground">{name}</span>):'—'}</div>;
}
export function TagEditor({ value, onChange, draft, onDraft, disabled }: { value:TagMetadata;onChange:(value:TagMetadata)=>void;draft:TagDraft;onDraft:(draft:TagDraft)=>void;disabled:boolean }) {
  const error=tagDraftError(value,draft);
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
    {!!value.tags.length&&<div aria-label="已添加标签" className="flex flex-wrap gap-2">{value.tags.map((name,index)=><span key={index} style={tagStyle(ownTagColor(value.tag_colors,name))} className="inline-flex max-w-full items-center gap-2 rounded-md bg-muted px-2 py-1 text-sm text-foreground"><button type="button" disabled={disabled} className="break-all text-start underline-offset-2 hover:underline" aria-label={`编辑标签 ${name}`} onClick={()=>edit(index)}>{name}</button><button type="button" disabled={disabled} className="shrink-0 text-xs opacity-80 hover:opacity-100" aria-label={`删除标签 ${name}`} onClick={()=>remove(index)}>删除</button></span>)}</div>}
    <div className="flex flex-wrap items-center gap-2"><Input aria-label="标签内容" placeholder="标签内容" maxLength={100} className="min-w-32 flex-1" disabled={disabled} value={draft.name} onChange={e=>onDraft({...draft,name:e.target.value})} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();apply();}}} /><Input type="color" aria-label="选择标签颜色" title="选择标签颜色" disabled={disabled} className="w-10 shrink-0 cursor-pointer p-1" value={validTagColor(draft.color)?draft.color:'#3B82F6'} onChange={e=>onDraft({...draft,color:e.target.value.toUpperCase()})}/><Input aria-label="标签颜色 HEX" placeholder="#RRGGBB" maxLength={7} disabled={disabled} className="w-28 shrink-0 font-mono" value={draft.color} onChange={e=>onDraft({...draft,color:e.target.value})}/><Button size="sm" type="button" variant="outline" disabled={disabled||!!error||!draft.name.trim()} onClick={apply}>{draft.index===null?'添加标签':'更新标签'}</Button>{draft.index!==null&&<Button size="sm" type="button" variant="ghost" disabled={disabled} onClick={()=>onDraft(newTagDraft())}>取消编辑标签</Button>}</div>
    {error&&<p role="alert" className="text-xs text-destructive">{error}</p>}
  </div>;
}
