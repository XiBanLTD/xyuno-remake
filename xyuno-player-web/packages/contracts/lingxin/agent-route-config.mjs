import { validPromptTexts } from '../runtime/prompt-texts.mjs';
import { layoutError } from '../runtime/lumeow-layout.mjs';
import { compressionPolicyError } from '../runtime/context-policy.mjs';

const steps = ['work', 'state', 'summary', 'memory'];
const layerSources = new Set(['work', 'state', 'summary', 'memory', 'tools', 'history']);
const layerKinds = new Set(['text', 'source', 'variable']);
const identifier = /^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/;
const variableIdentifier = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const textLimit = 16_000;
const unsafeText = /[\0\uD800-\uDFFF]/u;

export const panelInputs = {
  'card.characterName':'角色名称','user.name':'读者名称','user.input':'本轮用户输入',
  'turn.prose':'本轮定稿正文','card.outputRules':'作品输出规则','card.before':'前置栏规则',
  'card.after':'后置栏规则','panel.example':'启用的面板结构','panel.latest':'最近有效面板',
  'panel.variables':'面板绑定字段与当前值',
};
export const defaultPanelTemplate = {
  system:'你负责协作小说的状态记录。依据本轮输入与定稿正文，在最近有效面板上更新实际发生的变化。沿用角色卡的字段、标签、类名、绑定属性及嵌套顺序，包括未变化的固定字段。前置栏直接输出，后置栏完整包在 <state> 与 </state> 中。仅返回本轮启用的面板。',
  input:Object.entries(panelInputs).map(([key,label])=>label+'\n${'+key+'}').join('\n\n'),
};

export function defaultAgentConfig() {
  // Keep the persisted/default shape used by existing Agent routes. The admin
  // editor upgrades to v2 only when a custom layer or variable is added.
  return { steps: [...steps], inputTemplate: '{{input}}' };
}

export function agentConfigError(value) {
  if (value === null) return '';
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !['version', 'steps', 'inputTemplate', 'layers', 'variables', 'compressionPolicy', 'texts','thinkingLevel','panelTemplate','dialoguePreset','lumeowTexts','messageLayout'].includes(key)) || !validPromptTexts(value.texts))
    return 'Agent 配置包含未知字段。';
  if (value.dialoguePreset !== undefined && !['lumeow-v1','original'].includes(value.dialoguePreset)) return '未知对话模板。';
  if (value.messageLayout !== undefined && layoutError(value.messageLayout,value.dialoguePreset)) return layoutError(value.messageLayout,value.dialoguePreset);
  if (value.lumeowTexts !== undefined && (!Array.isArray(value.lumeowTexts) || value.lumeowTexts.length !== 4 ||
      value.lumeowTexts.some(t => typeof t !== 'string' || t.length > textLimit || unsafeText.test(t)) ||
      value.lumeowTexts[2].split('{{玩家输入}}').length !== 2)) return 'Lumeow 模板需要四段文本，user 段须包含一次 {{玩家输入}}。';
  if (value.panelTemplate !== undefined) {
    const p=value.panelTemplate;
    if (!p || typeof p!=='object' || Object.keys(p).some(k=>!['system','input'].includes(k)) ||
        [p.system,p.input].some(s=>typeof s!=='string' || !s.trim() || s.length>textLimit || unsafeText.test(s)) ||
        p.system.replaceAll('${card.outputRules}','').includes('${') || Array.from(p.input.matchAll(/\$\{([^}]*)\}/g),m=>m[1]).some(k=>!Object.hasOwn(panelInputs,k)) ||
        !p.input.includes('${turn.prose}')) return '状态栏需要指令和本轮定稿正文；数据段只能引用状态栏变量。';
  }
  const policyError = compressionPolicyError(value.compressionPolicy);
  if (policyError) return policyError;
  if (value.version !== undefined && value.version !== 2)
    return 'Agent 配置版本必须为 2。';
  if (!Array.isArray(value.steps) || value.steps.length !== steps.length ||
      !steps.every(step => value.steps.includes(step)))
    return '上下文步骤必须包含作品、状态、摘要、记忆各一次。';
  if (typeof value.inputTemplate !== 'string' || value.inputTemplate.length > 2000 ||
      unsafeText.test(value.inputTemplate) || !value.inputTemplate.includes('{{input}}') ||
      /\{\{|\}\}/.test(value.inputTemplate.replace('{{input}}', '')))
    return '输入模板最多 2000 字符，只能且必须包含一个 {{input}} 占位符。';
  if (value.variables !== undefined) {
    if (!Array.isArray(value.variables) || value.variables.length > 64)
      return 'Agent 变量最多 64 个。';
    const names = new Set();
    for (const variable of value.variables) {
      if (!variable || typeof variable !== 'object' || Array.isArray(variable) ||
          Object.keys(variable).some(key => !['name', 'value', 'description', 'enabled'].includes(key)) ||
          typeof variable.name !== 'string' || !variableIdentifier.test(variable.name) || names.has(variable.name) ||
          typeof variable.value !== 'string' || variable.value.length > textLimit || unsafeText.test(variable.value) ||
          (variable.description !== undefined && (typeof variable.description !== 'string' || variable.description.length > 500 || unsafeText.test(variable.description))) ||
          (variable.enabled !== undefined && typeof variable.enabled !== 'boolean'))
        return 'Agent 变量必须有唯一名称和不超过 16000 字符的文本值。';
      names.add(variable.name);
    }
  }
  if (value.layers !== undefined) {
    if (!Array.isArray(value.layers) || value.layers.length > 64)
      return 'Agent 自定义层最多 64 个。';
    const ids = new Set();
    const variables = new Set((value.variables || []).map(item => item?.name));
    for (const layer of value.layers) {
      if (!layer || typeof layer !== 'object' || Array.isArray(layer) ||
          Object.keys(layer).some(key => !['id', 'label', 'kind', 'source', 'content', 'variable', 'enabled', 'afterStep'].includes(key)) ||
          (layer.afterStep !== undefined && !steps.includes(layer.afterStep)) ||
          typeof layer.id !== 'string' || !identifier.test(layer.id) || ids.has(layer.id) ||
          typeof layer.kind !== 'string' || !layerKinds.has(layer.kind) ||
          (layer.label !== undefined && (typeof layer.label !== 'string' || layer.label.length > 120 || unsafeText.test(layer.label))) ||
          (layer.enabled !== undefined && typeof layer.enabled !== 'boolean'))
        return 'Agent 分层必须有唯一 ID、有效类型和安全字段。';
      ids.add(layer.id);
      if (layer.kind === 'source' && (typeof layer.source !== 'string' || !layerSources.has(layer.source)))
        return 'Agent 来源层只能使用作品、状态、摘要、记忆、工具或历史。';
      if (layer.kind === 'text' && (typeof layer.content !== 'string' || layer.content.length > textLimit || unsafeText.test(layer.content)))
        return 'Agent 文本层内容不能为空且不能超过 16000 字符。';
      if (layer.kind === 'variable' && (typeof layer.variable !== 'string' || !variables.has(layer.variable)))
        return 'Agent 变量层必须引用已定义的变量。';
      if (layer.kind !== 'source' && layer.source !== undefined)
        return '只有来源层可以指定 source。';
      if (layer.kind !== 'text' && layer.content !== undefined)
        return '只有文本层可以指定 content。';
      if (layer.kind !== 'variable' && layer.variable !== undefined)
        return '只有变量层可以指定 variable。';
    }
  }
  return '';
}
