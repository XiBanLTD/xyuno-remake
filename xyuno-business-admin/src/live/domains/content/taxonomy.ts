import { str, type Row } from '../../infra/api';
import type { FormSpec } from '../../shared/operations/forms';
export type TaxonomyKind = 'category' | 'tag';
export const taxonomyNames = { category: '作品分类', tag: '推荐标签' };
export const taxonomyScopes: [string, string][] = [['character', '角色卡'], ['story', '故事卡'], ['all', '角色卡和故事卡']];
export function taxonomySpec(kind: TaxonomyKind, row?: Row): FormSpec {
  const maxLength = kind === 'category' ? 30 : 50;
  return {
    title: `${row ? '编辑' : '新增'}${taxonomyNames[kind]}`,
    description: '平台统一词库。创建页和发现页的展示与顺序分别设置，顺序数字越小越靠前。停用后不再供新选择，已有作品内容保留。改名会自动保留旧名，历史名称与别名仅可追加。',
    path: 'product/taxonomy' + (row ? '/' + encodeURIComponent(str(row.id)) : ''), method: row ? 'PATCH' : 'POST',
    statusPath: 'product/taxonomy?kind=' + kind, requireChange: !!row, conflictRequiresRefresh: true,
    fields: [
      {key:'name', label:'名称', required:true, maxLength},
      {key:'aliases', label:'历史名称 / 别名', type:'textarea', disabled:!!row, placeholder:row ? '暂无历史别名' : '每行一个，用于兼容已有名称'},
      ...(row ? [{key:'new_aliases', label:'追加别名', type:'textarea' as const, placeholder:'每行一个；已有别名永久保留'}] : []),
      {key:'scope', label:'适用作品', type:'select', options:kind === 'category' ? taxonomyScopes.slice(0,1) : taxonomyScopes},
      {key:'enabled', label:'启用', type:'checkbox'},
      {key:'create_visible', label:'创建页展示', type:'checkbox'},
      {key:'create_order', label:'创建页顺序', type:'number', required:true},
      {key:'discover_visible', label:'发现页展示', type:'checkbox'},
      {key:'discover_order', label:'发现页顺序', type:'number', required:true},
    ],
    initial: {new_aliases:'',name:str(row?.name), aliases:Array.isArray(row?.aliases) ? row.aliases.join('\n') : '', scope:str(row?.scope) || (kind === 'category' ? 'character' : 'all'),
      enabled:String(row?.enabled ?? true), create_visible:String(row?.create_visible ?? true), discover_visible:String(row?.discover_visible ?? true),
      create_order:str(row?.create_order ?? 0), discover_order:str(row?.discover_order ?? 0)},
    body: value => ({kind, name:value.name.trim(), aliases:[...new Set([value.aliases,value.new_aliases || '',row && value.name.trim()!==row.name ? str(row.name) : ''].join('\n').split('\n').map(x=>x.trim()).filter(Boolean))], scope:value.scope,
      enabled:value.enabled === 'true', create_visible:value.create_visible === 'true', discover_visible:value.discover_visible === 'true',
      create_order:Number(value.create_order), discover_order:Number(value.discover_order), ...(row ? {revision:row.revision} : {})}),
    validate: body => {
      if (!str(body.name) || str(body.name).length > maxLength) throw new Error(`名称需为 1 至 ${maxLength} 字。`);
      if (Array.isArray(body.aliases) && (body.aliases.length > 64 || body.aliases.some(x=>str(x).length>maxLength))) throw new Error(`最多 64 个别名，每个不超过 ${maxLength} 字。`);
      if (![body.create_order,body.discover_order].every(x=>Number.isSafeInteger(x) && Number(x)>=0 && Number(x)<=1000000)) throw new Error('展示顺序需为 0 至 1000000 的整数。');
    },
  };
}
