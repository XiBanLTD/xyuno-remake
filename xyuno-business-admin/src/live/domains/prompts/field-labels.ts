import type { PromptContent } from './editor-model';

const fields: Record<string, string> = {
  id: '编号', title: '标题', body: '正文', enabled: '启用状态', includeTitle: '输出标题', headingLevel: '标题层级',
  name: '变量名称', label: '显示名称', group: '分组', description: '说明', type: '类型', source: '来源', required: '必填',
  defaultValue: '默认值', maxLength: '最长字符数', maxItems: '最多列表项数', order: '顺序',
};
const roots: Record<string, string> = { content: '提示词内容', sections: '提示词段落', variables: '变量定义', configText: '配套 JSON 配置', options: '输出设置', values: '变量值' };
const sources: Record<string, string> = { admin: '管理员配置', user_profile: '用户资料', user_input: '用户本次输入' };
function fieldLabel(field: string) {
  if (!field) return '';
  const [name, offset] = field.split(':');
  return ` · ${fields[name] ?? '其他字段'}${offset === undefined ? '' : `（第 ${Number(offset) + 1} 个字符）`}`;
}
export function promptFieldLabel(path: string, content: PromptContent, previous?: PromptContent): string {
  if (roots[path]) return roots[path];
  for (const kind of ['sections', 'variables'] as const) {
    if (path === `${kind}.order`) return kind === 'sections' ? '段落顺序' : '变量顺序';
    if (!path.startsWith(kind + '.')) continue;
    const items = content[kind], oldItems = previous?.[kind] ?? [];
    const stable = [...items, ...oldItems].find(item => path === `${kind}.${item.id}` || path.startsWith(`${kind}.${item.id}.`));
    const indexed = new RegExp(`^${kind}\\.(\\d+)(?:\\.(.*))?$`).exec(path);
    const item = stable ?? (indexed ? items[Number(indexed[1])] ?? oldItems[Number(indexed[1])] : undefined);
    const field = stable ? path.slice(`${kind}.${stable.id}`.length).replace(/^\./, '') : indexed?.[2] ?? '';
    if (kind === 'sections') {
      const section = item as PromptContent['sections'][number] | undefined;
      const index = section ? content.sections.findIndex(s => s.id === section.id) : indexed ? Number(indexed[1]) : -1;
      const number = index >= 0 ? `第 ${index + 1} 段` : '提示词段落';
      return `${number}${section?.title ? `「${section.title}」` : ''}${fieldLabel(field)}`;
    }
    const variable = item as PromptContent['variables'][number] | undefined;
    return `${variable?.name || variable?.label ? `变量「${variable.name || variable.label}」` : indexed ? `第 ${Number(indexed[1]) + 1} 个变量` : '变量定义'}${fieldLabel(field)}`;
  }
  const value = /^values\.([^.]+)(?:\.(.+))?$/.exec(path);
  if (value) return `变量值 · ${sources[value[1]] ?? '其他来源'}${value[2] ? ` · ${value[2]}` : ''}`;
  return '其他字段';
}
