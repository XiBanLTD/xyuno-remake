// Versioned, side-effect-free rules shared by the editor and the library API.
export const rendererVersion = 'prompt-v1';
const sources = ['admin', 'user_profile', 'user_input'];
const types = ['text', 'long_text', 'number', 'boolean', 'text_list'];
const namePattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
const placeholder = /\{\{([^{}]*)\}\}/g;
const xmlInvalid = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
const issue = (path, message, severity = 'error') => ({ path, message, severity });
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

export function validatePromptStructure(content) {
  const issues = [];
  if (!object(content)) return [issue('content', '草稿必须是对象。')];
  if (Object.keys(content).some(key => !['sections', 'variables', 'configText'].includes(key))) issues.push(issue('content', '草稿包含未知字段。'));
  if (!Array.isArray(content.sections) || content.sections.length > 200) issues.push(issue('sections', '段落必须是数组，最多 200 个。'));
  if (!Array.isArray(content.variables) || content.variables.length > 200) issues.push(issue('variables', '变量必须是数组，最多 200 个。'));
  if (typeof content.configText !== 'string' || content.configText.length > 100000) issues.push(issue('configText', '配套配置必须是文本，最多 100000 字符。'));
  for (const [index, section] of (Array.isArray(content.sections) ? content.sections : []).entries()) {
    const path = `sections.${index}`;
    if (!object(section)) { issues.push(issue(path, '段落必须是对象。')); continue; }
    if (Object.keys(section).some(key => !['id', 'title', 'body', 'enabled', 'includeTitle', 'headingLevel'].includes(key))) issues.push(issue(path, '段落包含未知字段。'));
    if (typeof section.id !== 'string' || !section.id || section.id.length > 100) issues.push(issue(`${path}.id`, '段落 ID 无效。'));
    for (const field of ['title', 'body']) if (typeof section[field] !== 'string' || section[field].length > (field === 'title' ? 500 : 200000)) issues.push(issue(`${path}.${field}`, '段落标题或正文类型／长度无效。'));
    if (typeof section.enabled !== 'boolean' || typeof section.includeTitle !== 'boolean') issues.push(issue(path, '段落启停和标题输出必须为布尔值。'));
    if (!Number.isInteger(section.headingLevel) || section.headingLevel < 1 || section.headingLevel > 6) issues.push(issue(`${path}.headingLevel`, '标题层级须为 1 至 6。'));
  }
  for (const [index, variable] of (Array.isArray(content.variables) ? content.variables : []).entries()) {
    const path = `variables.${index}`;
    if (!object(variable)) { issues.push(issue(path, '变量必须是对象。')); continue; }
    if (Object.keys(variable).some(key => !['id', 'name', 'label', 'group', 'description', 'type', 'source', 'required', 'defaultValue', 'maxLength', 'maxItems'].includes(key))) issues.push(issue(path, '变量包含未知字段。'));
    for (const field of ['id', 'name', 'label', 'group', 'description', 'type', 'source']) if (typeof variable[field] !== 'string' || variable[field].length > 10000) issues.push(issue(`${path}.${field}`, '变量字段必须为文本且不超过 10000 字符。'));
    if (typeof variable.required !== 'boolean') issues.push(issue(`${path}.required`, '必填标记须为布尔值。'));
  }
  return issues;
}

function valueIssues(variable, value, path) {
  const issues = [];
  const valid = variable.type === 'number' ? typeof value === 'number' && Number.isFinite(value)
    : variable.type === 'boolean' ? typeof value === 'boolean'
    : variable.type === 'text_list' ? Array.isArray(value) && value.every(item => typeof item === 'string')
    : typeof value === 'string';
  if (!valid) return [issue(path, `「${variable.label || variable.name}」的值不符合声明类型。`)];
  if (variable.maxLength !== undefined && (typeof value === 'string' ? value.length > variable.maxLength : Array.isArray(value) && value.some(item => item.length > variable.maxLength))) issues.push(issue(path, '值超过长度限制。'));
  if (variable.maxItems !== undefined && Array.isArray(value) && value.length > variable.maxItems) issues.push(issue(path, '列表超过数量限制。'));
  return issues;
}

export function validatePrompt(content) {
  const issues = validatePromptStructure(content);
  if (issues.length) return issues;
  const ids = new Set(), names = new Set(), used = new Set();
  for (const [index, variable] of content.variables.entries()) {
    const path = `variables.${index}`;
    if (!variable.id || ids.has(`v:${variable.id}`)) issues.push(issue(`${path}.id`, '变量 ID 为空或重复。'));
    ids.add(`v:${variable.id}`);
    if (!namePattern.test(variable.name)) issues.push(issue(`${path}.name`, '变量名称须以字母或下划线开头，仅含字母、数字和下划线。'));
    if (names.has(variable.name)) issues.push(issue(`${path}.name`, '变量名称重复。'));
    names.add(variable.name);
    if (!types.includes(variable.type)) issues.push(issue(`${path}.type`, '变量类型无效。'));
    if (!sources.includes(variable.source)) issues.push(issue(`${path}.source`, '变量来源无效。'));
    for (const field of ['maxLength', 'maxItems']) if (variable[field] !== undefined && (!Number.isSafeInteger(variable[field]) || variable[field] < 1 || variable[field] > 200000)) issues.push(issue(`${path}.${field}`, '限制须为 1 至 200000 的整数。'));
    if (own(variable, 'defaultValue') && types.includes(variable.type)) issues.push(...valueIssues(variable, variable.defaultValue, `${path}.defaultValue`));
  }
  if (!content.sections.length || !content.sections.some(section => section.enabled)) issues.push(issue('sections', '至少需要一个启用段落。'));
  for (const [index, section] of content.sections.entries()) {
    const path = `sections.${index}`;
    if (ids.has(`s:${section.id}`)) issues.push(issue(`${path}.id`, '段落 ID 重复。'));
    ids.add(`s:${section.id}`);
    if (!section.title.trim()) issues.push(issue(`${path}.title`, '请填写段落标题。'));
    if (!section.body.trim()) issues.push(issue(`${path}.body`, '请填写段落正文。'));
    if (xmlInvalid.test(section.body) || xmlInvalid.test(section.title) || xmlInvalid.test(section.id)) issues.push(issue(path, '段落包含 XML 1.0 不支持的字符。'));
    // Titles are literal metadata; interpolation is supported only in bodies.
    for (const match of section.body.matchAll(placeholder)) {
      used.add(match[1]);
      if (!namePattern.test(match[1]) || !names.has(match[1])) issues.push(issue(`${path}.body:${match.index}`, `未声明或无效的变量引用：{{${match[1]}}}。`));
    }
    const remaining = section.body.replace(placeholder, '');
    if (remaining.includes('{{') || remaining.includes('}}')) issues.push(issue(`${path}.body`, '变量占位符不完整。'));
  }
  for (const [index, variable] of content.variables.entries()) if (!used.has(variable.name)) issues.push(issue(`variables.${index}`, `变量「${variable.name}」尚未使用。`, 'warning'));
  try { if (!object(JSON.parse(content.configText))) issues.push(issue('configText', '配套配置必须是 JSON 对象。')); }
  catch (error) { issues.push(issue('configText', `JSON 无效：${error.message}`)); }
  return issues;
}

const xml = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;').replace(/\r/g, '&#13;');
const xmlAttribute = value => xml(value).replace(/\n/g, '&#10;').replace(/\t/g, '&#9;');
// Variables are plain text, including line starts; source Markdown stays intact.
const markdown = value => value.replace(/\\/g, '\\\\').replace(/([`*_{}\[\]()#+\-.!|<>~])/g, '\\$1').replace(/&/g, '&amp;').replace(/\r/g, '&#13;').replace(/\n/g, '&#10;');
const asText = value => Array.isArray(value) ? value.join('\n') : String(value);

export function renderPrompt(content, options) {
  const issues = validatePrompt(content);
  if (validatePromptStructure(content).length) return { text: '', issues };
  if (!['markdown', 'xml'].includes(options.format) || !['template', 'filled'].includes(options.mode)) return { text: '', issues: [...issues, issue('options', '输出格式或预览模式无效。')] };
  const values = options.values ?? {};
  if (options.mode === 'filled' && !object(values)) return { text: '', issues: [...issues, issue('values', '示例值必须按来源提供对象。')] };
  for (const [source, entries] of Object.entries(options.mode === 'filled' ? values : {})) {
    if (!sources.includes(source) || !object(entries)) { issues.push(issue(`values.${source}`, '示例值来源无效。')); continue; }
    for (const name of Object.keys(entries)) if (!content.variables.some(variable => variable.source === source && variable.name === name)) issues.push(issue(`values.${source}.${name}`, '该来源没有声明此变量，不能覆盖其他来源。'));
  }
  const resolved = new Map();
  if (options.mode === 'filled') for (const variable of content.variables) {
    const entries = object(values[variable.source]) ? values[variable.source] : {};
    const explicit = own(entries, variable.name);
    const present = explicit || own(variable, 'defaultValue');
    const value = explicit ? entries[variable.name] : variable.defaultValue;
    const path = `values.${variable.source}.${variable.name}`;
    if (present) {
      const errors = valueIssues(variable, value, path);
      issues.push(...errors);
      if (errors.length) continue;
      if (variable.required && (value === '' || Array.isArray(value) && value.length === 0)) { issues.push(issue(path, `缺少必填值：${variable.label || variable.name}。`)); continue; }
      if (xmlInvalid.test(asText(value))) { issues.push(issue(path, '示例值包含 XML 1.0 不支持的字符。')); continue; }
      resolved.set(variable.name, asText(value));
    } else if (variable.required) issues.push(issue(path, `缺少必填值：${variable.label || variable.name}。`));
    else resolved.set(variable.name, '');
  }
  const sections = content.sections.filter(section => section.enabled).map(section => {
    // XML escapes the completed body once. Markdown escapes only substituted values.
    const body = options.mode === 'template' ? section.body : section.body.replace(placeholder, (token, name) => resolved.has(name) ? (options.format === 'markdown' ? markdown(resolved.get(name)) : resolved.get(name)) : token);
    if (options.format === 'xml') return `  <section id="${xmlAttribute(section.id)}"${section.includeTitle ? ` title="${xmlAttribute(section.title)}"` : ''}>\n    <content>${xml(body)}</content>\n  </section>`;
    return `${section.includeTitle ? `${'#'.repeat(section.headingLevel)} ${markdown(section.title)}\n\n` : ''}${body}`;
  });
  return { text: options.format === 'xml' ? `<prompt>\n${sections.join('\n')}\n</prompt>` : sections.join('\n\n'), issues };
}

export function diffPrompt(previous, next) {
  const differences = [];
  const compare = (path, before, after) => { if (JSON.stringify(before) !== JSON.stringify(after)) differences.push({ path, before, after }); };
  for (const kind of ['sections', 'variables']) {
    const before = new Map(previous[kind].map(item => [item.id, item]));
    const after = new Map(next[kind].map(item => [item.id, item]));
    compare(`${kind}.order`, [...before.keys()], [...after.keys()]);
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      if (!before.has(id) || !after.has(id)) compare(`${kind}.${id}`, before.get(id) ?? null, after.get(id) ?? null);
      else for (const field of new Set([...Object.keys(before.get(id)), ...Object.keys(after.get(id))])) compare(`${kind}.${id}.${field}`, before.get(id)[field], after.get(id)[field]);
    }
  }
  compare('configText', previous.configText, next.configText);
  return differences;
}
