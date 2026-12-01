export type TagMetadata = { tags:string[]; tag_colors?:Record<string,string> };
export type TagDraft = { index:number|null; name:string; color:string };
export const newTagDraft = ():TagDraft => ({ index:null,name:'',color:'#3B82F6' });
export const validTagColor = (value:unknown):value is string => typeof value==='string'&&/^#[0-9a-fA-F]{6}$/.test(value);
export function withPendingTag<T extends TagMetadata>(value:T,draft:TagDraft):T {
  if(draft.index===null&&!draft.name.trim()) return value;
  const tags=[...value.tags],colors={...value.tag_colors};
  const name=draft.name.trim(),old=draft.index===null?undefined:tags[draft.index];
  if(draft.index===null) tags.push(name); else tags[draft.index]=name;
  if(old!==undefined&&old!==name&&!tags.includes(old)) delete colors[old];
  if(draft.color) Object.defineProperty(colors,name,{value:validTagColor(draft.color)?draft.color.toUpperCase():draft.color,enumerable:true,configurable:true,writable:true});
  else delete colors[name];
  return {...value,tags,tag_colors:colors};
}
export function tagDraftError(value:TagMetadata,draft:TagDraft):string {
  if(draft.index===null&&!draft.name.trim()) return '';
  const name=draft.name.trim();
  if(!name) return '标签内容不能为空。';
  if(name.length>100) return '标签内容不能超过 100 字符。';
  if(draft.index===null&&value.tags.length>=20) return '最多添加 20 个标签。';
  if(value.tags.some((tag,index)=>tag===name&&index!==draft.index)) return '该标签已存在。';
  if(draft.color&&!validTagColor(draft.color)) return '颜色使用 #RRGGBB 格式。';
  return '';
}
export function tagStyle(color:unknown) {
  if(!validTagColor(color)) return undefined;
  return {backgroundColor:`color-mix(in srgb, ${color} 9%, var(--card))`,borderColor:`color-mix(in srgb, ${color} 28%, var(--border))`};
}
export function ownTagColor(colors:Record<string,string>|undefined,name:string) { return colors&&Object.hasOwn(colors,name)?colors[name]:undefined; }
