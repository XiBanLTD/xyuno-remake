import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
export function TagFilter({ options,value,onChange }: {options:string[];value:string[];onChange:(tags:string[])=>void}) {
  const [search,setSearch]=useState('');
  const tags=[...new Set([...options,...value])].filter(tag=>tag.toLocaleLowerCase().includes(search.toLocaleLowerCase()));
  return <div className="flex min-w-0 flex-wrap items-center gap-1.5"><Popover onOpenChange={open=>{if(!open)setSearch('');}}><PopoverTrigger asChild><Button size="sm" variant="outline" className="h-9" aria-label="筛选标签">标签{value.length>0&&<span className="rounded-sm bg-muted px-1.5 text-xs">{value.length}</span>}</Button></PopoverTrigger><PopoverContent align="start" className="w-64 max-w-[calc(100vw-2rem)] p-2">
    <Input aria-label="搜索筛选标签" placeholder="搜索标签" className="h-8" value={search} onChange={e=>setSearch(e.target.value)} />
    <p className="px-2 py-2 text-xs text-muted-foreground">匹配任一所选标签</p>
    <div className="grid max-h-64 gap-0.5 overflow-auto">{tags.map(tag=><label key={tag} className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-2 text-sm hover:bg-accent"><Checkbox aria-label={`筛选标签 ${tag}`} checked={value.includes(tag)} disabled={!value.includes(tag)&&value.length>=20} onCheckedChange={checked=>onChange(checked===true?[...value,tag]:value.filter(name=>name!==tag))}/><span className="min-w-0 break-all">{tag}</span></label>)}{!tags.length&&<p className="px-2 py-3 text-sm text-muted-foreground">暂无匹配标签</p>}</div>
  </PopoverContent></Popover>{value.map(tag=><Button type="button" key={tag} variant="ghost" size="sm" aria-label={`移除筛选标签 ${tag}`} className="h-7 gap-1 rounded-md border bg-muted/40 px-2 text-xs" onClick={()=>onChange(value.filter(name=>name!==tag))}>{tag}<span aria-hidden="true" className="ms-1 text-muted-foreground">×</span></Button>)}{!!value.length&&<Button type="button" size="sm" variant="ghost" className="h-7 px-1.5 text-xs text-muted-foreground" onClick={()=>onChange([])}>清空标签</Button>}</div>;
}
