import { Parser, parseFragment, serialize, serializeOuter } from 'parse5';
import { layoutText } from './opening-layout.mjs';
import { fillStatus, validStatusValue } from './status-filler.mjs';
import { renderXmlPanel, xmlPanelRoots, xmlDisplayRules } from './xml-panels.mjs';
import { projectOpeningPanels } from './opening-panels.mjs';
import { renderAgentPanel } from './agent-panels.mjs';
import { parse as parseCss, generate as generateCss, walk, lexer } from 'css-tree';
import { renderProse, isPlainOpening, proseAssetIds, semanticStyles, semanticClass, renderNamedBlock, messageSpeaker } from './semantic-prose.mjs';
import { inspectIsolatedPresentation, runtimeCss, runtimeHtml, isolatedDocument, presentationAssetVariables, presentationImageUrl, ISOLATED_HTML_LIMIT } from './presentation-runtime.mjs';

import { stripInnerOs } from './inner-os.mjs';
import { filterLockedStyles, protectInlineStyle, protectOsControls } from './xyuno-author-css.mjs';
import { avatarFrame, compileDisplayCss, displayStyleSource } from './display-compat.mjs';
export { compileAuthorCss } from './xyuno-author-css.mjs';

// This module deliberately has no DOM, Node or network dependencies. The API
// and browser run the same rules. Legacy cards remain static; explicit isolated
// cards are only executable in an opaque sandbox, never in the application DOM.
const FIELDS = ['before', 'after', 'showcase', 'css'];
const META_FIELDS = ['version', 'shell', 'xmlDisplayRules'];
export const PRESENTATION_ASSET_ID = /^asset_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const PRESENTATION_HTML_LIMIT = 12000;
export const PRESENTATION_CSS_LIMIT = 16000;
export const PRESENTATION_TOTAL_LIMIT = 40000;
const HTML_LIMIT = PRESENTATION_HTML_LIMIT;
const CSS_LIMIT = PRESENTATION_CSS_LIMIT;
const TOTAL_LIMIT = PRESENTATION_TOTAL_LIMIT;
const KEY = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const statusPath = path => path === 'presentation.before' || path === 'presentation.after';
const svgShapes = new Set('svg g path rect circle ellipse line polyline polygon'.split(' '));
const blockedStatusTags = new Set('html head body base link meta title script style iframe frame frameset object embed audio video source form input textarea select button template noscript noembed noframes xmp plaintext math foreignobject'.split(' '));
const statusSemantic = tag => semanticClass(tag) || tag === 'charname' || tag === 'think';
const TAGS = new Set((
  'div section article aside header footer main span p br hr strong em b i u s ' +
  'mark small del ins sub sup h1 h2 h3 h4 h5 h6 pre code blockquote q cite abbr ' +
  'time address ul ol li dl dt dd figure figcaption table caption colgroup col ' +
  'thead tbody tfoot tr td th details summary ruby rt rp bdi bdo a img'
).split(' '));
const VOID_TAGS = new Set(['br', 'hr', 'col', 'img', 'source']);
const GLOBAL_ATTRIBUTES = new Set(['class', 'id', 'title', 'lang', 'dir', 'role', 'hidden']);
const PROPERTIES = new Set((
  'align-content align-items align-self aspect-ratio background background-color ' +
  'background-image background-position background-repeat background-size background-origin ' +
  'background-clip border border-width border-style border-color border-radius ' +
  'border-top border-right border-bottom border-left border-top-width border-right-width ' +
  'border-bottom-width border-left-width border-top-style border-right-style border-bottom-style ' +
  'border-left-style border-top-color border-right-color border-bottom-color border-left-color ' +
  'border-top-left-radius border-top-right-radius border-bottom-left-radius border-bottom-right-radius ' +
  'border-block border-inline border-block-start border-block-end border-inline-start border-inline-end ' +
  'border-collapse border-spacing block-size min-block-size max-block-size inline-size min-inline-size ' +
  'max-inline-size box-sizing box-shadow color column-count column-width column-gap column-rule ' +
  'column-rule-color column-rule-style column-rule-width column-span columns break-inside ' +
  'content cursor display flex flex-basis flex-direction flex-flow flex-grow flex-shrink flex-wrap ' +
  'float clear font font-family font-size font-style font-weight font-variant font-variant-numeric ' +
  'font-stretch gap row-gap grid grid-area grid-auto-columns grid-auto-flow grid-auto-rows ' +
  'grid-column grid-column-start grid-column-end grid-row grid-row-start grid-row-end ' +
  'grid-template grid-template-areas grid-template-columns grid-template-rows ' +
  'height min-height max-height width min-width max-width hyphens justify-content justify-items ' +
  'justify-self letter-spacing line-height list-style list-style-type list-style-position ' +
  'margin margin-top margin-right margin-bottom margin-left margin-block margin-block-start ' +
  'margin-block-end margin-inline margin-inline-start margin-inline-end opacity order outline ' +
  'outline-color outline-offset outline-style outline-width overflow overflow-x overflow-y ' +
  'overflow-wrap overscroll-behavior padding padding-top padding-right padding-bottom padding-left ' +
  'padding-block padding-block-start padding-block-end padding-inline padding-inline-start ' +
  'padding-inline-end place-content place-items place-self pointer-events position top right bottom ' +
  'left inset inset-block inset-block-start inset-block-end inset-inline inset-inline-start ' +
  'inset-inline-end table-layout text-align text-align-last text-decoration text-decoration-color ' +
  'text-decoration-line text-decoration-style text-decoration-thickness text-indent text-overflow ' +
  'text-shadow text-transform text-underline-offset text-wrap transform transform-origin ' +
  'transition transition-delay transition-duration transition-property transition-timing-function ' +
  'vertical-align visibility white-space word-break word-spacing writing-mode z-index ' +
  'object-fit object-position mask-image -webkit-mask-image backdrop-filter -webkit-backdrop-filter ' +
  '-webkit-text-stroke -webkit-text-stroke-width -webkit-text-stroke-color'
).split(' '));
const FUNCTIONS = new Set((
  'rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix light-dark ' +
  'linear-gradient repeating-linear-gradient radial-gradient repeating-radial-gradient ' +
  'conic-gradient repeating-conic-gradient calc min max clamp var repeat minmax fit-content ' +
  'translate translatex translatey translatez translate3d scale scalex scaley scalez scale3d ' +
  'rotate rotatex rotatey rotatez rotate3d skew skewx skewy matrix matrix3d perspective ' +
  'cubic-bezier steps blur'
).split(' '));
const VALUE_NODES = new Set([
  'Value', 'Function', 'Identifier', 'Number', 'Dimension', 'Percentage', 'Hash',
  'String', 'Operator', 'Parentheses', 'Brackets', 'Ratio',
]);
const PSEUDO_CLASSES = new Set((
  'hover active focus focus-visible focus-within first-child last-child only-child ' +
  'nth-child nth-last-child first-of-type last-of-type only-of-type nth-of-type ' +
  'nth-last-of-type not is where empty open'
).split(' '));
const PSEUDO_ELEMENTS = new Set(['before', 'after', 'first-letter', 'first-line', 'marker', 'selection']);
const MEDIA_FEATURES = new Set((
  'width min-width max-width prefers-color-scheme ' +
  'prefers-reduced-motion hover any-hover pointer any-pointer resolution min-resolution ' +
  'max-resolution'
).split(' '));
// External fonts are intentionally narrow. A role card cannot point at an
// arbitrary tracking endpoint; uploaded assets are represented by asset IDs
// and resolved by the platform before rendering.
const EXTERNAL_FONT_ORIGINS = new Set([
  'https://fonts.googleapis.com',
  'https://fonts.gstatic.com',
]);
// The host sizes its iframe from the rendered content. Depending on that
// iframe's height would create a resize feedback loop, even without scripts.
const HEIGHT_DEPENDENT_UNITS = /^(?:(?:s|l|d)?v(?:h|b|i|min|max)|cq\w*)$/i;

function record(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function primitive(value) {
  return typeof value === 'string' || typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value));
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function diagnosticsCollector(initial = []) {
  const diagnostics = [...initial];
  const seen = new Set(initial.map((item) => JSON.stringify(item)));
  return {
    diagnostics,
    add(level, code, path, message) {
      const item = { level, code, path, message };
      const key = JSON.stringify(item);
      if (!seen.has(key) && diagnostics.length < 100) {
        diagnostics.push(item);
        seen.add(key);
      }
    },
  };
}

function templateText(text, keys, collector, path, resolve) {
  return text.replace(/\{\{([\s\S]*?)\}\}|\{\{|\}\}/g, (whole, content) => {
    const key = content?.trim();
    if (!key || !KEY.test(key)) {
      collector.add('error', 'template_syntax', path, '占位符仅支持 {{变量名}} 或 {{char}}，不支持表达式或未闭合的括号。');
      return resolve ? '—' : whole;
    }
    if (key !== 'char' && !keys.has(key)) {
      collector.add('error', 'template_unknown_variable', path, `占位符 ${key} 尚未在玩法变量中声明。`);
      return resolve ? '—' : whole;
    }
    return resolve ? resolve(key, path) : whole;
  });
}

function cssError(collector, code, path, message) {
  collector.add('error', code, path, message);
  return false;
}

function safeExternalFontUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && EXTERNAL_FONT_ORIGINS.has(url.origin) &&
      !url.username && !url.password && url.pathname.length <= 512;
  } catch {
    return false;
  }
}

function safeValue(value, collector, path, { allowFontUrls = false } = {}) {
  let valid = true;
  walk(value, (node) => {
    if (node.type === 'Url') {
      const raw = String(node.value || '').trim();
      if (!allowFontUrls || !safeExternalFontUrl(raw))
        valid = cssError(collector, 'css_url', path, '字体 URL 只允许 HTTPS 的受信字体源。');
    } else if (!VALUE_NODES.has(node.type)) {
      valid = cssError(collector, 'css_value', path, `不支持 CSS 值语法 ${node.type}；不允许资源加载或未解析的代码。`);
    } else if (node.type !== 'String' && [node.name, node.unit, node.value].some((part) => typeof part === 'string' && part.includes('\\'))) {
      valid = cssError(collector, 'css_escape', path, 'CSS 属性名、函数和关键字不支持反斜线转义，请直接书写。');
    } else if (node.type === 'Function' && !FUNCTIONS.has(node.name.toLowerCase())) {
      valid = cssError(collector, 'css_function', path, `不支持 CSS 函数 ${node.name}()；不允许脚本、资源或属性读取。`);
    } else if (node.type === 'Dimension' && HEIGHT_DEPENDENT_UNITS.test(node.unit)) {
      valid = cssError(collector, 'css_viewport_height', path, '预览按内容自动计算高度，不支持 vh、vi、vb、vmin、vmax 或容器尺寸单位；请使用 px、em、rem、% 或 vw。');
    } else if (['Number', 'Dimension', 'Percentage'].includes(node.type) &&
      (!Number.isFinite(Number(node.value)) || Math.abs(Number(node.value)) > 10000)) {
      valid = cssError(collector, 'css_number', path, 'CSS 数值必须有限，绝对值不能超过 10000。');
    } else if (node.type === 'Dimension' && ['s', 'ms'].includes(node.unit.toLowerCase())) {
      const seconds = Number(node.value) / (node.unit.toLowerCase() === 'ms' ? 1000 : 1);
      if (seconds < 0 || seconds > 3)
        valid = cssError(collector, 'css_duration', path, '样式过渡的时长和延迟必须在 0–3 秒之间。');
    }
  });
  return valid;
}

function declaration(node, collector, path, options = {}) {
  if (node.type !== 'Declaration') {
    cssError(collector, 'css_declaration', path, '这里只支持 CSS 属性声明，不支持嵌套规则或其他代码。');
    return '';
  }
  const property = node.property.toLowerCase();
  const custom = /^--[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(node.property);
  if (options.fontFace && !['font-family', 'font-style', 'font-weight', 'font-display', 'src'].includes(property)) {
    cssError(collector, 'css_font_face_property', path, `@font-face 不支持 ${node.property}。`);
    return '';
  }
  if (!options.fontFace && !custom && !PROPERTIES.has(property)) {
    cssError(collector, 'css_property', path, `不支持 CSS 属性 ${node.property}；动画、行为和资源属性不可用。`);
    return '';
  }
  if (!safeValue(node.value, collector, path, { allowFontUrls: options.fontFace && property === 'src' })) return '';
  const value = generateCss(node.value);
  // These properties may not defer their safety check through var()/calc().
  if (property === 'position' && !/^(static|relative|absolute)$/.test(value.toLowerCase())) {
    cssError(collector, 'css_position', path, 'position 只支持 static、relative、absolute，不支持固定定位或变量。');
    return '';
  }
  if (property === 'writing-mode' && value.toLowerCase() !== 'horizontal-tb') {
    if (!['vertical-rl', 'vertical-lr'].includes(value.toLowerCase())) {
      cssError(collector, 'css_writing_mode', path, 'writing-mode 只支持 horizontal-tb、vertical-rl、vertical-lr；卡片根节点始终保持横排。');
      return '';
    }
  }
  if (['mask-image', '-webkit-mask-image'].includes(property)) {
    const nodes = [...node.value.children];
    if (!(nodes.length === 1 && ((nodes[0].type === 'Identifier' && nodes[0].name === 'none') ||
      (nodes[0].type === 'Function' && /^(?:linear|radial)-gradient$/i.test(nodes[0].name))))) {
      cssError(collector, 'css_mask', path, '遮罩只支持单个 linear-gradient()、radial-gradient() 或 none，不支持资源地址、变量或多层遮罩。');
      return '';
    }
  }
  if (['backdrop-filter', '-webkit-backdrop-filter'].includes(property)) {
    if (!/^(?:none|blur\((?:\d+(?:\.\d+)?|\.\d+)px\))$/i.test(value) ||
      (value !== 'none' && Number(value.slice(5, -3)) > 24)) {
      cssError(collector, 'css_backdrop', path, '毛玻璃仅支持 none 或 blur(0–24px)，请直接填写像素值。');
      return '';
    }
  }
  if (['-webkit-text-stroke', '-webkit-text-stroke-width'].includes(property)) {
    const nodes = [...node.value.children];
    const width = nodes.find((part) => part.type === 'Dimension' || part.type === 'Number');
    if (!width || (width.type === 'Dimension' && width.unit.toLowerCase() !== 'px') ||
      Number(width.value) < 0 || Number(width.value) > 4 || /\b(?:var|calc|min|max|clamp)\(/i.test(value)) {
      cssError(collector, 'css_text_stroke', path, '文字描边宽度需要直接填写 0–4px，不支持变量或计算表达式。');
      return '';
    }
  }
  if (property === 'z-index' && value !== 'auto' &&
      (!/^-?\d+$/.test(value) || Number(value) < -10 || Number(value) > 100)) {
    cssError(collector, 'css_z_index', path, 'z-index 只支持 auto 或 -10–100 之间的整数。');
    return '';
  }
  if (property.startsWith('transition') && /\b(?:var|calc|min|max|clamp)\(/i.test(value)) {
    cssError(collector, 'css_duration', path, '过渡参数需要直接声明，不能通过变量或表达式绕过时长限制。');
    return '';
  }
  if (!custom) {
    const matched = lexer.matchProperty(property, node.value);
    // css-tree intentionally cannot resolve custom properties. Their token
    // trees have already passed the same URL/function checks above.
    if (matched.error && !/var\(/i.test(value) && !(options.fontFace && property === 'src')) {
      cssError(collector, 'css_invalid_value', path, `CSS 属性 ${node.property} 的值不受支持或格式不正确。`);
      return '';
    }
  }
  return `${node.property}:${value}${node.important ? '!important' : ''}`;
}

function selector(node, collector, path) {
  if (node.type !== 'Selector') return '';
  let valid = true;
  walk(node, (part) => {
    if (part.type === 'Raw' || part.type === 'NestingSelector') {
      valid = cssError(collector, 'css_selector', path, '不支持未解析的选择器、CSS 嵌套或父级引用。');
    } else if (part.type === 'TypeSelector' &&
      (part.name.includes('|') || /^(?:html|body|head)$/i.test(part.name))) {
      valid = cssError(collector, 'css_scope', path, '样式只能作用于卡片内部，不能选择 html、body、head 或其他命名空间。');
    } else if (part.type === 'PseudoClassSelector' && !PSEUDO_CLASSES.has(part.name.toLowerCase())) {
      valid = cssError(collector, 'css_selector', path, `不支持伪类 :${part.name}，不能选择页面根节点或宿主。`);
    } else if (part.type === 'PseudoElementSelector' && !PSEUDO_ELEMENTS.has(part.name.toLowerCase())) {
      valid = cssError(collector, 'css_selector', path, `不支持伪元素 ::${part.name}。`);
    } else if (part.type === 'AttributeSelector' && part.name.name.includes('|')) {
      valid = cssError(collector, 'css_selector', path, '不支持带命名空间的属性选择器。');
    }
  });
  const parts = [...node.children];
  if (!parts.length || parts[0].type === 'Combinator')
    valid = cssError(collector, 'css_selector', path, '选择器必须从卡片内的元素开始。');
  if (parts.length === 1 && parts[0].type === 'TypeSelector' && parts[0].name === '*')
    valid = cssError(collector, 'css_scope', path, '不支持全局 * 选择器；可使用 .xyuno-card * 限定卡片范围。');
  const firstCombinator = parts.findIndex((part) => part.type === 'Combinator');
  const firstCompound = firstCombinator < 0 ? parts : parts.slice(0, firstCombinator);
  const targetsRoot = firstCompound.some((part) =>
    (part.type === 'ClassSelector' && part.name === 'xyuno-card') ||
    (part.type === 'AttributeSelector' && part.name.name === 'data-card-root'));
  if (targetsRoot && firstCombinator >= 0 && ![' ', '>'].includes(parts[firstCombinator].name))
    valid = cssError(collector, 'css_scope', path, '不能通过卡片根节点的相邻选择器选择卡片以外的元素。');
  if (!valid) return '';
  const source = generateCss(node);
  return targetsRoot ? source : `.xyuno-card ${source}`;
}

function mediaPrelude(node, collector, path) {
  if (!node) return '';
  let valid = true;
  const allowed = new Set(['AtrulePrelude', 'MediaQueryList', 'MediaQuery', 'Condition',
    'Feature', 'Identifier', 'Dimension', 'Number', 'Ratio', 'Operator']);
  walk(node, (part) => {
    if (!allowed.has(part.type))
      valid = cssError(collector, 'css_media', path, '媒体查询只支持宽度、配色、指针、分辨率和减少动态效果条件。');
    if (part.type === 'Feature' && !MEDIA_FEATURES.has(part.name.toLowerCase()))
      valid = cssError(collector, 'css_media', path, `不支持媒体条件 ${part.name}。`);
    if (part.type === 'Dimension' && HEIGHT_DEPENDENT_UNITS.test(part.unit))
      valid = cssError(collector, 'css_viewport_height', path, '媒体查询不能依赖自动测量的 iframe 高度，请使用 px、em、rem 或 vw。');
    if (part.type === 'MediaQuery' && part.mediaType && !['all', 'screen', 'print'].includes(part.mediaType.toLowerCase()))
      valid = cssError(collector, 'css_media', path, `不支持媒体类型 ${part.mediaType}。`);
    if (['Number', 'Dimension'].includes(part.type) &&
      (!Number.isFinite(Number(part.value)) || Math.abs(Number(part.value)) > 10000))
      valid = cssError(collector, 'css_number', path, '媒体查询的尺寸必须有限且不超过 10000。');
  });
  return valid ? generateCss(node) : '';
}

function stylesheetNodes(nodes, collector, path, depth = 0) {
  if (depth > 8) {
    cssError(collector, 'css_depth', path, 'CSS 嵌套不能超过 8 层。');
    return '';
  }
  const output = [];
  for (const node of nodes) {
    if (node.type === 'Rule' && node.prelude?.type === 'SelectorList') {
      const selectors = [...node.prelude.children].map((item) => selector(item, collector, path)).filter(Boolean);
      const declarations = [...node.block.children].map((item) => declaration(item, collector, path)).filter(Boolean);
      if (selectors.length && declarations.length) output.push(`${selectors.join(',')}{${declarations.join(';')}}`);
    } else if (node.type === 'Atrule' && node.name.toLowerCase() === 'media' && node.block) {
      const prelude = mediaPrelude(node.prelude, collector, path);
      const body = stylesheetNodes(node.block.children, collector, path, depth + 1);
      if (prelude && body) output.push(`@media ${prelude}{${body}}`);
    } else if (node.type === 'Atrule' && node.name.toLowerCase() === 'font-face' && node.block) {
      const declarations = [...node.block.children]
        .map((item) => declaration(item, collector, path, { fontFace: true }))
        .filter(Boolean);
      if (declarations.length) output.push(`@font-face{${declarations.join(';')}}`);
    } else {
      cssError(collector, 'css_rule', path, node.type === 'Atrule'
        ? `不支持 @${node.name}；当前只支持静态样式、@media 和受信的 @font-face。`
        : '不支持这段 CSS 规则；请使用普通选择器和属性声明。');
    }
  }
  return output.join('');
}

function sanitizeCss(source, collector, path, inline = false) {
  if (!source.trim()) return '';
  if (source.includes('{{')) {
    cssError(collector, 'template_css', path, 'CSS 中不支持变量占位符；变量只能出现在 HTML 文本节点中。');
    return '';
  }
  try {
    const ast = parseCss(source, {
      context: inline ? 'declarationList' : 'stylesheet',
      parseCustomProperty: true,
      onParseError: () => cssError(collector, 'css_parse', path, 'CSS 格式不正确，未解析的片段已从预览移除。'),
    });
    const result = inline
      ? [...ast.children].map((node) => declaration(node, collector, path)).filter(Boolean).join(';')
      : stylesheetNodes(ast.children, collector, path);
    return result;
  } catch {
    cssError(collector, 'css_parse', path, 'CSS 无法解析，请检查括号、引号和声明格式。');
    return '';
  }
}

function attribute(tag, attr, collector, path) {
  const { name, value } = attr;
  if (statusPath(path) && svgShapes.has(tag)) {
    const key = name.toLowerCase();
    if (key === 'xmlns' && tag === 'svg' && value === SVG_NAMESPACE) return value;
    if (!attr.namespace && !attr.prefix) {
      if (['x','y','x1','x2','y1','y2','width','height','cx','cy','rx','ry','r','stroke-width','opacity','viewbox','points'].includes(key) &&
          /^[-+.\d,eE%\s]+$/.test(value)) return value;
      if (key === 'd' && tag === 'path' && /^[MmLlHhVvCcSsQqTtAaZz\d+.\s,eE-]+$/.test(value)) return value;
      if (['fill','stroke'].includes(key) && /^(?:#[a-f\d]{3,8}|[a-z]+)$/i.test(value)) return value;
      if (key === 'stroke-linecap' && ['butt','round','square'].includes(value) ||
          key === 'stroke-linejoin' && ['miter','round','bevel'].includes(value)) return value;
    }
  }
  if (statusPath(path) && (tag === 'message' && ['speaker','who'].includes(name) || tag === 'think' && name === 'label')) return value.slice(0, 80);
  if (/\{\{|\}\}/.test(value)) {
    collector.add('error', 'template_attribute', path, `属性 ${name} 中不支持占位符；请将变量放到元素的文本内容中。`);
    return null;
  }
  if (attr.namespace || attr.prefix) {
    collector.add('error', 'html_attribute', path, `不支持带命名空间的属性 ${name}。`);
    return null;
  }
  if (name === 'style') return sanitizeCss(value, collector, `${path}.style`, true) || null;
  if (['img', 'audio', 'source'].includes(tag)) {
    if (name === 'src' && tag === 'img') {
      const url = approvedExternalImageUrl(value);
      if (url) return url;
      collector.add('error', 'html_image_src', path, '正文图片只允许 HTTPS 外链，且不能包含用户名或密码。');
      return null;
    }
    if (name === 'data-asset-id') {
      if (PRESENTATION_ASSET_ID.test(value)) return value;
      collector.add('error', 'html_asset_id', path, '媒体需要有效的平台 asset ID，请使用已授权素材。');
      return null;
    }
    if (name === 'alt' && tag === 'img') return value.slice(0, 500);
    if (name === 'type' && tag === 'source' && /^[\w.+-]+\/[\w.+-]+$/.test(value)) return value;
    if (name === 'controls' && tag === 'audio') return '';
    if (name === 'loop' && tag === 'audio') return '';
    if (name === 'preload' && tag === 'audio' && ['none', 'metadata'].includes(value)) return value;
    if (['width', 'height'].includes(name) && /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 4096) return value;
    if (name === 'loading' && ['lazy', 'eager'].includes(value)) return value;
  }
  if (GLOBAL_ATTRIBUTES.has(name)) {
    if (name === 'dir' && !['ltr', 'rtl', 'auto'].includes(value.toLowerCase())) {
      collector.add('error', 'html_attribute_value', path, 'dir 属性只支持 ltr、rtl、auto。');
      return null;
    }
    return value;
  }
  if (/^(?:aria|data)-[a-z][a-z0-9_-]*$/.test(name)) return value;
  if (name === 'open' && tag === 'details') return '';
  if (name === 'reversed' && tag === 'ol') return '';
  if (name === 'scope' && tag === 'th' && ['row', 'col', 'rowgroup', 'colgroup'].includes(value)) return value;
  if (name === 'datetime' && ['time', 'ins', 'del'].includes(tag)) return value;
  if ((['colspan', 'rowspan'].includes(name) && ['td', 'th'].includes(tag)) ||
      (name === 'span' && ['col', 'colgroup'].includes(tag))) {
    if (/^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 100) return value;
  }
  if ((name === 'start' && tag === 'ol') || (name === 'value' && tag === 'li')) {
    if (/^-?\d+$/.test(value) && Math.abs(Number(value)) <= 10000) return value;
  }
  collector.add('error', 'html_attribute', path, `不支持 <${tag}> 的 ${name} 属性；事件、链接、资源和表单属性不可用。`);
  return null;
}

// Auditing tokenizer events, through parse5's tree builder, also catches tags
// it would silently discard (such as <html>, <body>, nested forms and doctypes).
// No user token is ever serialized directly; the resulting tree is allowlisted
// separately below. Pinning parse5 in the lockfile protects this parser hook.
class AuditedParser extends Parser {
  onStartTag(token) {
    this.auditTag?.(token);
    super.onStartTag(token);
  }
  onEndTag(token) {
    this.auditEndTag?.(token);
    super.onEndTag(token);
  }
  onDoctype(token) {
    this.auditDoctype?.();
    super.onDoctype(token);
  }
}

function htmlTree(source, collector, path) {
  const parser = AuditedParser.getFragmentParser(null, {
    onParseError: (error) => collector.add('error', 'html_parse', path, `HTML 格式不正确（${error.code}），预览已按安全结构修复。`),
  });
  const disallowTag = (tag) => collector.add('error', 'html_tag', path, `不支持 <${tag}>；只允许静态卡片布局、授权图片或 HTTPS 外链图片，不允许脚本、音频、表单或嵌入页面。`);
  const checkTag = tag => {
    if (TAGS.has(tag) || statusPath(path) && (svgShapes.has(tag) || statusSemantic(tag))) return;
    if (statusPath(path) && !blockedStatusTags.has(tag))
      collector.add('warning', 'html_tag_unwrapped', path, `已移除未识别的 <${tag}>，保留可显示内容。`);
    else disallowTag(tag);
  };
  parser.auditTag = (token) => {
    checkTag(token.tagName);
    if (['audio', 'source'].includes(token.tagName) && !token.attrs.some((attr) => attr.name === 'data-asset-id' && PRESENTATION_ASSET_ID.test(attr.value)))
      collector.add('error', 'html_asset_id', path, '音频只能引用已授权的平台素材：data-asset-id="asset_…"。');
    if (token.tagName === 'img') {
      const hasAsset = token.attrs.some((attr) => attr.name === 'data-asset-id' && PRESENTATION_ASSET_ID.test(attr.value));
      const src = token.attrs.find((attr) => attr.name === 'src')?.value;
      if (hasAsset && src !== undefined) collector.add('error', 'html_image_src', path, '图片请在已授权的平台素材和 HTTPS 外链之间二选一。');
      else if (!hasAsset && !approvedExternalImageUrl(src)) collector.add('error', 'html_image_src', path, '正文图片需要 HTTPS 外链，或使用已授权的平台素材 data-asset-id="asset_…"。');
    }
    for (const attr of token.attrs) attribute(token.tagName, attr, collector, path);
  };
  parser.auditEndTag = (token) => checkTag(token.tagName);
  parser.auditDoctype = () => collector.add('error', 'html_document', path, '请只填写 HTML 片段，不要包含文档类型、html、head 或 body。');
  parser.tokenizer.write(source, true);
  return parser.getFragment();
}

function serializeTree(nodes, options, depth = 0) {
  const { collector, path, keys, resolve, styles = true, assetUrls, unavailableLabel } = options;
  if (depth > 40) {
    collector.add('error', 'html_depth', path, 'HTML 嵌套不能超过 40 层。');
    return '';
  }
  const output = [];
  for (const node of nodes) {
    if (node.nodeName === '#text') {
      output.push(escapeHtml(options.literalStatusText ? node.value : templateText(node.value, keys, collector, path, resolve)));
      continue;
    }
    if (node.nodeName === '#comment') continue;
    const tag = node.tagName;
    const status = statusPath(path);
    const svg = status && node.namespaceURI === SVG_NAMESPACE && svgShapes.has(tag);
    if (!svg && node.namespaceURI !== HTML_NAMESPACE) continue;
    if (!svg && !TAGS.has(tag) && !(status && statusSemantic(tag))) {
      if (status && !blockedStatusTags.has(tag) && !svgShapes.has(tag))
        output.push(serializeTree(node.childNodes || [], options, depth + 1));
      continue;
    }
    if (status && (tag === 'think' || tag === 'charname')) {
      output.push(renderNamedBlock(tag, serializeTree(node.childNodes || [], options, depth + 1), node.attrs.find(a => a.name === 'label')?.value));
      continue;
    }
    const assetId = ['img', 'audio', 'source'].includes(tag) && node.attrs.find((item) => item.name === 'data-asset-id')?.value;
    const externalSrc = tag === 'img' && !PRESENTATION_ASSET_ID.test(assetId || '') && approvedExternalImageUrl(node.attrs.find((item) => item.name === 'src')?.value);
    if (['img', 'audio', 'source'].includes(tag) && !PRESENTATION_ASSET_ID.test(assetId || '') && !externalSrc) continue;
    const mediaUrl = ['img', 'audio', 'source'].includes(tag) && resolve ? approvedImageUrl(assetUrls?.[assetId]) : '';
    if (['img', 'audio', 'source'].includes(tag) && resolve && !mediaUrl && !externalSrc) {
      collector.add('warning', 'image_unavailable', path, `图片 ${assetId} 尚未加载或无访问权限。`);
      const alt = node.attrs.find((item) => item.name === 'alt')?.value || (tag === 'img' ? '图片暂不可用' : '音频暂不可用');
      if (unavailableLabel && tag === 'img') {
        // 保留经过校验的尺寸和样式，避免审核缺图时压缩整个版面。
        const get = (name) => {
          const attr = node.attrs.find(item => item.name === name);
          return attr ? attribute(tag, attr, collector, path) || '' : '';
        };
        const width = get('width'), height = get('height');
        const size = `${width ? `width:${width}px;` : ''}${height ? `height:${height}px;` : ''}`;
        output.push(`<span class="xyuno-image-unavailable xyuno-image-placeholder ${escapeHtml(get('class'))}" role="img" aria-label="${escapeHtml(alt)}" style="${escapeHtml(size + (styles ? get('style') : ''))}"><span>${escapeHtml(alt)}</span><small>${escapeHtml(unavailableLabel)}</small></span>`);
      } else output.push(`<span class="xyuno-image-unavailable" role="img" aria-label="${escapeHtml(alt)}">${escapeHtml(alt)}</span>`);
      continue;
    }
    const classes = status && semanticClass(tag);
    const attrs = [];
    if (classes) {
      const authorClasses = node.attrs.find(a => a.name === 'class')?.value.split(/\s+/) || [];
      attrs.push(` class="${escapeHtml([...new Set([...classes.split(' '), ...authorClasses.filter(Boolean)])].join(' '))}"`);
      const speaker = messageSpeaker(node);
      if (speaker) attrs.push(` speaker="${escapeHtml(speaker)}" data-who="${escapeHtml(speaker)}"`);
    }
    for (const attr of node.attrs) {
      if (!styles && attr.name === 'style') continue;
      if (classes && (attr.name === 'class' || tag === 'message' && ['speaker','who','data-who'].includes(attr.name))) continue;
      let value = attribute(tag, attr, collector, path);
      if (value && attr.name === 'style')
        value = protectInlineStyle(node.attrs.find(a => a.name === 'class')?.value, value,
          (code, message) => collector.add('warning', code, path, message)) || null;
      if (resolve && attr.name === 'style' && /\bwriting-mode:vertical-/.test(value || ''))
        value += ';max-height:1200px!important;max-inline-size:1200px!important;overflow:auto';
      if (value !== null) attrs.push(` ${attr.name}="${escapeHtml(value)}"`);
    }
    if (mediaUrl) attrs.push(` src="${escapeHtml(mediaUrl)}" decoding="async" referrerpolicy="no-referrer"`);
    if (VOID_TAGS.has(tag)) output.push(`<${tag}${attrs.join('')}>`);
    else {
      const body = serializeTree(node.childNodes ?? [], options, depth + 1);
      if (tag !== 'svg' || body.trim()) output.push(`<${tag}${attrs.join('')}>${body}</${tag}>`);
    }
  }
  return output.join('');
}

function approvedImageUrl(value) {
  if (typeof value !== 'string' || value.length > 8192 || /[\u0000-\u0020\\]/.test(value)) return '';
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

function approvedExternalImageUrl(value) {
  if (typeof value !== 'string' || value.length > 8192 || /[\u0000-\u0020\\]/.test(value)) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

export function presentationAssetIds(presentation) {
  const ids = new Set();
  if (!record(presentation)) return [];
  for (const match of String(presentation.css || '').matchAll(/\/assets\/(asset_[a-f0-9-]{36})\.(?:woff2?|ttf)\b/gi))
    ids.add(match[1]);
  for (const field of ['before', 'after', 'showcase', 'bodyCode', 'openingHtml']) {
    if (typeof presentation[field] !== 'string') continue;
    const pending = [...parseFragment(presentation[field].slice(0, presentation.runtime === 'isolated' ? ISOLATED_HTML_LIMIT : HTML_LIMIT)).childNodes];
    while (pending.length) {
      const node = pending.pop();
      if (['img', 'audio', 'source'].includes(node.tagName) && node.namespaceURI === HTML_NAMESPACE) {
        const value = node.attrs.find((attr) => attr.name === 'data-asset-id')?.value;
        if (PRESENTATION_ASSET_ID.test(value || '')) ids.add(value);
      }
      pending.push(...(node.childNodes || []));
      if (node.content) pending.push(...(node.content.childNodes || []));
    }
  }
  return [...ids];
}
export const extractPresentationAssetIds = presentationAssetIds;

function variableKeys(variables, collector) {
  const keys = new Set();
  if (variables === undefined) return keys;
  if (!record(variables)) {
    collector.add('error', 'variables_type', 'variables', '玩法变量定义必须是对象。');
    return keys;
  }
  for (const [key, definition] of Object.entries(variables)) {
    if (!KEY.test(key) || !record(definition)) {
      collector.add('error', 'variables_definition', `variables.${key}`, '变量需要有效的名称和定义对象。');
      continue;
    }
    keys.add(key);
  }
  return keys;
}

export function hasPresentation(presentation) {
  return record(presentation) && (FIELDS.some((field) =>
    typeof presentation[field] === 'string' && presentation[field].trim().length > 0) ||
    presentation.runtime === 'isolated' && [presentation.bodyCode,presentation.openingHtml].some(value => typeof value === 'string' && value.trim()));
}

export function presentationInitialValues(variables) {
  const values = {};
  if (!record(variables)) return values;
  for (const [key, definition] of Object.entries(variables)) {
    if (KEY.test(key) && record(definition) && Object.hasOwn(definition, 'default') && validStatusValue(definition.type, definition.default))
      Object.defineProperty(values, key, { value: definition.default, enumerable: true, writable: true, configurable: true });
  }
  return values;
}

export function inspectPresentation(presentation, variables) {
  if (record(presentation) && presentation.runtime === 'isolated') {
    const result = inspectIsolatedPresentation(presentation);
    const collector = diagnosticsCollector(result.diagnostics);
    variableKeys(variables, collector);
    result.diagnostics = collector.diagnostics;
    result.valid = !result.diagnostics.some(item => item.level === 'error');
    result.assetIds = presentationAssetIds(result.presentation);
    return result;
  }
  const collector = diagnosticsCollector();
  const output = { before: '', after: '', showcase: '', css: '' };
  const keys = variableKeys(variables, collector);
  if (presentation === undefined) return { valid: !collector.diagnostics.some((item) => item.level === 'error'), presentation: output, diagnostics: collector.diagnostics, assetIds: [] };
  if (!record(presentation)) {
    collector.add('error', 'presentation_type', 'presentation', '展示与美化必须是包含 before、after、showcase、css 的对象。');
    return { valid: false, presentation: output, diagnostics: collector.diagnostics, assetIds: [] };
  }
  for (const field of Object.keys(presentation)) {
    if (!FIELDS.includes(field) && !META_FIELDS.includes(field))
      collector.add('error', 'presentation_field', `presentation.${field}`, `不支持展示字段 ${field}。`);
  }
  if (presentation.version !== undefined) {
    if (presentation.version !== 2)
      collector.add('error', 'presentation_version', 'presentation.version', '展示版本只支持 2；未指定版本的旧卡保持原样。');
    else output.version = 2;
  }
  if (presentation.shell !== undefined) {
    if (presentation.version !== 2 || !['none', 'panel'].includes(presentation.shell))
      collector.add('error', 'presentation_shell', 'presentation.shell', '展示外壳只支持新版展示中的 none 或 panel。');
    else output.shell = presentation.shell;
  }
  if (presentation.xmlDisplayRules !== undefined)
    output.xmlDisplayRules = xmlDisplayRules(presentation.xmlDisplayRules, message =>
      collector.add('error', 'xml_display_rule', 'presentation.xmlDisplayRules', message));
  const regexUnits = output.xmlDisplayRules ? JSON.stringify(output.xmlDisplayRules).length : 0;
  const total = regexUnits + FIELDS.reduce((sum, field) => sum + (typeof presentation[field] === 'string' ? presentation[field].length : 0), 0);
  if (total > TOTAL_LIMIT)
    collector.add('error', 'presentation_total_limit', 'presentation', `展示代码合计不能超过 ${TOTAL_LIMIT} 个 UTF-16 字符（当前 ${total}）。`);
  for (const field of FIELDS) {
    const value = presentation[field];
    const path = `presentation.${field}`;
    if (value === undefined) continue;
    if (typeof value !== 'string') {
      collector.add('error', 'presentation_field_type', path, '展示字段必须是文本。');
      continue;
    }
    const limit = field === 'css' ? CSS_LIMIT : HTML_LIMIT;
    if (value.length > limit)
      collector.add('error', 'presentation_field_limit', path, `此字段不能超过 ${limit} 个 UTF-16 字符（当前 ${value.length}）；预览只检查前 ${limit} 字符。`);
    // Limit parsing work as well as save size. Never modify the caller's draft.
    const source = field === 'css' ? filterLockedStyles(value.slice(0, limit), (code, message) =>
      collector.add('warning', code, path, message)) : value.slice(0, limit);
    output[field] = field === 'css'
      ? presentation.version === 2 ? (compileDisplayCss(source).diagnostics.forEach(d => collector.add(d.level, d.code, d.path, d.message)), source) : sanitizeCss(source, collector, path)
      : statusPath(path) && xmlPanelRoots(source) ? source.trim()
      : serializeTree(htmlTree(source, collector, path).childNodes, { collector, path, keys });
    if (output[field].length > limit)
      collector.add('error', 'presentation_normalized_field_limit', path, `安全转义与样式隔离后的内容为 ${output[field].length} 字符，超过 ${limit} 字符上限；请缩短此字段。`);
  }
  const normalizedTotal = regexUnits + FIELDS.reduce((sum, field) => sum + output[field].length, 0);
  if (normalizedTotal > TOTAL_LIMIT)
    collector.add('error', 'presentation_normalized_total_limit', 'presentation', `安全转义与样式隔离后的展示代码合计为 ${normalizedTotal} 字符，超过 ${TOTAL_LIMIT} 字符上限。`);
  return { valid: !collector.diagnostics.some((item) => item.level === 'error'), presentation: output, diagnostics: collector.diagnostics, assetIds: presentationAssetIds(output) };
}

function trustedColor(value, fallback) {
  if (typeof value !== 'string' || value.length > 160 || /[;{}<>\\]/.test(value)) return fallback;
  try {
    const ast = parseCss(value, { context: 'value' });
    if (lexer.matchProperty('color', ast).error || !safeValue(ast, diagnosticsCollector(), 'theme') || /\bvar\(/i.test(value)) return fallback;
    return generateCss(ast);
  } catch { return fallback; }
}

function cachedStylesheet(make) {
  const cache = new Map();
  return source => {
    if (!cache.has(source)) {
      if (cache.size >= 12) cache.delete(cache.keys().next().value);
      cache.set(source, make(source));
    }
    return cache.get(source);
  };
}

const verticalGuards = cachedStylesheet(source => {
  if (!source || !source.includes('writing-mode')) return '';
  const output = [];
  walk(parseCss(source), (node) => {
    if (node.type !== 'Rule' || !node.block || node.prelude?.type !== 'SelectorList') return;
    if ([...node.block.children].some((item) => item.type === 'Declaration' && item.property === 'writing-mode' && /^vertical-/.test(generateCss(item.value))))
      output.push(`${generateCss(node.prelude)}{max-height:1200px!important;max-inline-size:1200px!important;overflow:auto}`);
  });
  return output.join('');
});

function baseStyles(dark, fontSize, shell, colors, serif, hasShowcase) {
  const defaults = dark
    ? { ink: '#e9e5f1', muted: '#b8adc5', accent: '#d4b9fc', soft: '#342c40', surface: '#282330', line: '#52495e' }
    : { ink: '#302a3e', muted: '#75677f', accent: '#72529b', soft: '#eee5f6', surface: '#f7f3fb', line: '#ded6e8' };
  const tokens = Object.entries(defaults).map(([key, value]) => `--${key}:${trustedColor(colors?.[key], value)}`).join(';');
  return `:root{color-scheme:${dark ? 'dark' : 'light'}}
${hasShowcase ? `@layer xyuno-scrollbars {
  :is(html,body,.xyuno-card,.xyuno-showcase,.xyuno-showcase *){scrollbar-width:none!important}
  :is(html,body,.xyuno-card,.xyuno-showcase,.xyuno-showcase *)::-webkit-scrollbar{display:none!important;width:0!important;height:0!important}
}` : ''}
html,body{margin:0;padding:0;background:transparent;overflow:hidden;overflow-wrap:anywhere}.xyuno-card{scrollbar-width:none}.xyuno-card::-webkit-scrollbar{width:0;height:0}
body{${tokens};--prose-accent:var(--accent);color:var(--ink);font-family:${serif ? '"Noto Serif CJK SC","Songti SC","STSong",Georgia,serif' : 'system-ui,-apple-system,"Segoe UI",sans-serif'};font-size:${fontSize}px;line-height:1.75}
*,*::before,*::after{box-sizing:border-box}
.xyuno-card{position:relative;display:flow-root;isolation:isolate;max-width:100%;overflow:auto;--xyuno-ink:var(--ink);--xyuno-muted:var(--muted);--xyuno-accent:var(--accent);--xyuno-soft:var(--soft);--xyuno-surface:var(--surface);--xyuno-line:var(--line)}
.xyuno-scene-bar,.xyuno-state-bar,.xyuno-showcase{margin:0 0 16px;${shell === 'panel' ? 'padding:14px 16px;border:1px solid var(--line);border-radius:12px;background:var(--surface)' : 'padding:0;border:0;border-radius:0;background:transparent'}}
.xyuno-state-bar{margin:4px 0 0;display:flow-root}:where(.xyuno-state-bar>p:first-child){margin-block-start:0}:where(.xyuno-prose p){margin:0;white-space:pre-wrap}.xyuno-prose .xyuno-dialogue{color:var(--accent)}
.xyuno-prose strong{font-weight:700}table{max-width:100%;border-collapse:collapse}th,td{padding:6px 10px;text-align:left}pre{white-space:pre-wrap;overflow-wrap:anywhere}details>summary{cursor:pointer}
.xyuno-card img{display:block;max-width:100%;height:auto;object-fit:contain}.xyuno-image-unavailable{display:block;padding:12px;border:1px dashed var(--line);color:var(--muted);font-size:.85em}
details{max-width:100%}details>summary{padding:8px 0;transition:color .3s ease}details>summary:hover{color:var(--accent)}details>summary:focus-visible{outline:2px solid var(--accent);outline-offset:3px}details[open]>summary{margin-bottom:8px}
html[data-xyuno-stalled-layout] .xyuno-card details::details-content{transition:none!important}
@supports(interpolate-size:allow-keywords){details{interpolate-size:allow-keywords}details::details-content{block-size:0;overflow:hidden;transition:block-size .3s ease,content-visibility .3s;transition-behavior:allow-discrete}details[open]::details-content{block-size:auto}}
.xyuno-image-placeholder{position:relative;display:flex;align-items:center;justify-content:center;min-height:0;aspect-ratio:2/3;max-width:100%;background:var(--soft);border:1px dashed var(--line);border-radius:10px;color:var(--muted)}.xyuno-image-placeholder small{position:absolute;right:8px;top:8px;padding:3px 8px;background:var(--surface);border-radius:6px;color:var(--ink);font-size:12px}
${semanticStyles}
:where(.xyuno-opening :is(narration,message,scene,emphasize,status)){white-space:pre-line}
:where(.xyuno-opening > narration){display:block}
:where(.xyuno-prose[data-xyuno-message-kind="reply"] :is(narration,message,.chat)){white-space:pre-line}
:where(.xyuno-prose[data-xyuno-message-kind="reply"] narration){display:block}
/* Reserve an avatar gutter outside the authored bubble. Do not replace the
   bubble's display, background, border, radius, width or inner spacing. */
.xyuno-prose[data-xyuno-pure-chat="true"]{margin-left:44px}
.xyuno-prose :where(message:has(>.xyuno-pure-avatar)){position:relative}
/* Pure-chat keeps the toggle anchored to the last dialogue line. The outer
   block keeps one geometry in both states; only the state content is added
   below it, so opening the details never changes the arrow's horizontal or
   vertical anchor. */
.xyuno-pure-chat-block{position:relative;display:block;width:100%;max-width:100%;margin:0}
.xyuno-pure-chat-reply{display:block;max-width:100%;position:relative}
.xyuno-after-collapsed{position:relative;display:block;width:100%;height:0;margin:0;padding:0}
.xyuno-after-collapsed>summary{position:absolute;right:0;top:-24px;width:24px;height:24px;padding:0;border:0;list-style:none;cursor:pointer;color:var(--accent);font-size:0;z-index:2}
.xyuno-after-collapsed>summary::-webkit-details-marker{display:none}
.xyuno-after-collapsed>summary::after{content:'';position:absolute;left:7px;top:7px;border:5px solid transparent;border-top-color:currentColor}
.xyuno-after-collapsed[open]{height:auto;margin:0;padding-top:24px}
.xyuno-after-collapsed[open]>summary::after{left:7px;top:4px;border-top-color:transparent;border-bottom-color:currentColor}
.xyuno-after-collapsed>.xyuno-state-bar{width:100%;max-width:none;margin:0}
.xyuno-after-collapsed:not([open])>.xyuno-state-bar{display:none!important}
.xyuno-after-collapsed>summary span{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
:where(scene,status){display:block}
@media(prefers-reduced-motion:reduce){.xyuno-card,.xyuno-card *,.xyuno-card *::before,.xyuno-card *::after,.xyuno-card details::details-content{transition:none!important;animation:none!important}}`;
}

// Preserve legacy semantic selectors on replies without importing opening-only
// backgrounds or layout. Transform CSS AST selectors, never author HTML/data.
export const replyAuthorCss = cachedStylesheet(source => {
  if (typeof source !== 'string') return '';
  if (!source || !source.includes('xyuno-opening')) return source;
  let ast;
  try { ast = parseCss(source); } catch { return source; }
  walk(ast, { visit: 'Rule', enter(rule, item, list) {
    if (rule.prelude?.type !== 'SelectorList') return;
    const aliases = [], roots = [];
    for (const selector of rule.prelude.children.toArray()) {
      const parts = selector.children.toArray();
      if (parts[0]?.type !== 'ClassSelector' || parts[0].name !== 'xyuno-opening') continue;
      if (parts.length === 1) roots.push(selector);
      const target = parts[2];
      const semantic = target?.type === 'TypeSelector' && ['message','narration','emphasize'].includes(target.name) ||
        target?.type === 'ClassSelector' && ['xyuno-message','xyuno-message-bubble','xyuno-narration','xyuno-message-narration','xyuno-emphasize','xyuno-message-emphasize'].includes(target.name);
      if (parts[1]?.type !== 'Combinator' || ![' ', '>'].includes(parts[1].name) || !semantic) continue;
      const copy = parseCss(generateCss(selector), { context: 'selector' });
      copy.children.first.name = 'xyuno-prose';
      aliases.push(copy);
    }
    for (const alias of aliases) rule.prelude.children.appendData(alias);
    // Custom properties declared on the opening root are dependencies of its
    // semantic rules. Inherit those values only, never root layout/decoration.
    if (roots.length) {
      const variables = rule.block.children.toArray().filter(n => n.type === 'Declaration' && n.property.startsWith('--'));
      if (variables.length) {
        const extra = parseCss('.xyuno-prose{' + variables.map(n => generateCss(n)).join(';') + '}').children.first;
        if (list && item) list.insertData(extra, item.next);
      }
    }
  } });
  return generateCss(ast);
});

// Opening identity is exclusive to the actual first message. All assistant
// messages share xyuno-prose for the public semantic styling contract.
function replyContainer(body, options) {
  const user = options.messageRole === 'user';

  const cast = !user && options.multiCharacter ? ' data-xyuno-multi-character="true"' : '';
  return `<div class="xyuno-prose${!user && options.opening ? ' xyuno-opening' : ''}${user ? '' : ' xyuno-para'}" data-xyuno-role="${user ? 'user' : 'assistant'}" data-xyuno-message-kind="${options.opening ? 'opening' : 'reply'}"${cast}>${body}</div>`;
}
const usesOpeningChat = cachedStylesheet(body => Boolean(body?.includes('chat') &&
  parseFragment(body).childNodes.some(block => block.tagName === 'template' &&
    block.attrs.some(a => a.name === 'data-xyuno-opening-index') &&
    block.content.childNodes.some(node => ['div','span'].includes(node.tagName) &&
      node.attrs.some(a => a.name === 'class' && a.value.split(/\s+/).includes('chat')) &&
      node.childNodes.every(child => child.nodeName === '#text') &&
      node.childNodes.some(child => child.value.trim())))));

function conversationProse(options, values) {
  if (options.opening && options.messageRole !== 'user' && isPlainOpening(options.text || ''))
    return renderProse(options.text || '', { opening: true });
  if (options.messageRole === 'user') return renderProse(options.text || '', { assetUrls: options.assetUrls });
  if (options.presentation?.version !== 2 && !options.messageRole && !options.pureChat?.enabled)
    return renderProse(options.text || '', { assetUrls: options.assetUrls });
  let source = stripInnerOs(options.text || '');
  const pure = !options.opening && options.pureChat?.enabled;

  if (!/<[a-z][\w:-]*\b/i.test(source))
    source = renderProse(source, { semantic: true, opening: !!options.opening, messageTag: 'message' });
  return runtimeHtml(source, {
    reply: true, opening: !!options.opening, pureChat: pure, scripts: false, styles: options.styles !== false, values,
    openingChat: options.styles !== false && options.presentation?.css?.includes('.chat') &&
      (options.presentation.lumeowDialogue === true ||
        options.messageRole === 'assistant' && !options.opening && usesOpeningChat(options.presentation.bodyCode)),
    character: options.character, multiCharacter: options.multiCharacter, assetUrls: options.assetUrls,
    externalResources: options.externalResources === true,
    protagonist: (options.styles !== false && avatarFrame(options.presentation?.css, 'char')) ? { name: options.character,
      url: options.assets?.avatar || options.assetUrls?.[options.avatarAssetId || ''] } : undefined,
  });
}

// Position display-only imports between actual opening paragraphs. Edits to
// the semantic opening remain authoritative, including when a paragraph is removed.
function openingWithBlocks(reply, bodyCode, variables, values, warn) {
  const labels = new Map();
  for (const [key, definition] of Object.entries(variables || {})) {
    if (definition?.type !== 'string' || !definition.label) continue;
    const label = (definition.label + (definition.description || '')).trim();
    labels.set(label, labels.has(label) ? '' : values[key] ?? '');
  }
  const paragraphs = parseFragment(reply).childNodes.filter(n => n.nodeName !== '#text' || n.value.trim()).map(serializeOuter);
  const gaps = Array.from({length:paragraphs.length+1}, () => []);
  for (const block of parseFragment(bodyCode).childNodes) {
    const index = block.tagName === 'template' && block.attrs.find(a => a.name === 'data-xyuno-opening-index')?.value;
    if (typeof index === 'string' && /^\d{1,8}$/.test(index))
      gaps[Math.min(Number(index), paragraphs.length)].push(fillStatus(serialize(block.content), values, warn, labels));
    else gaps[paragraphs.length].push(serializeOuter(block));
  }
  return gaps.map((parts,index) => parts.join('') + (paragraphs[index] || '')).join('');
}

export function renderPresentation(options = {}, replyBodyOnly = false) {
  if (options.opening || options.agentPanels) options = {...options,presentation:projectOpeningPanels(options.presentation)};
  const inspected = inspectPresentation(options.presentation, options.variables);
  const panels = {};
  for (const side of ['before','after']) {
    const example = inspected.presentation[side];
    if (options[side] === false || !example) continue;
    if (xmlPanelRoots(example)) {
      panels[side] = renderXmlPanel(example, options.agentPanels?.[side] || example, inspected.presentation.xmlDisplayRules, side)
        ?? renderXmlPanel(example, example, [], side);
    } else if (options.agentPanels?.[side]) {
      panels[side] = renderAgentPanel(inspected.presentation[side], options.agentPanels[side], options.variables,
        {char:options.character, ...options.values}, inspected.presentation.runtime === 'isolated' ? ISOLATED_HTML_LIMIT : HTML_LIMIT);
    }
  }
  const hasShowcase = options.showcase !== false && !!inspected.presentation.showcase?.trim();
  const authoredCss = inspected.presentation.css || '';
  const sourceCss = !options.opening && options.messageRole === 'assistant'
    ? replyAuthorCss(authoredCss) : authoredCss;
  const compiled = options.presentation?.version === 2 && options.styles !== false
    ? compileDisplayCss(sourceCss, options.workId || 'preview') : undefined;
  if (inspected.presentation.runtime === 'isolated') {
    const p = inspected.presentation;
    const values = options.values ?? presentationInitialValues(options.variables);
    let islandSource = '';
    const render = field => options[field] === false ? '' : runtimeHtml(panels[field] ?? p[field], {
      path: `presentation.${field}`, scripts: field === 'showcase',
      importedStyles: field === 'showcase' ? p.css : undefined,
      literalStatusText: panels[field] != null,
      onIsland: code => { islandSource = code; },
      nonce: options.nonce, values, character: options.character,
      assetUrls: options.assetUrls, styles: options.styles !== false,
      externalResources: options.externalResources === true,
    });
    const user = options.messageRole === 'user';
    const useLayout = options.opening && !user && p.openingHtml && layoutText(p.openingHtml) === options.text;
    const prose = useLayout ? render('openingHtml') : conversationProse(options, values);
    const reply = options.opening && !user && p.bodyCode ? openingWithBlocks(prose, render('bodyCode'), options.variables, values,
      (code, message) => inspected.diagnostics.push({level:'warning', code, path:'presentation.bodyCode', message})) : prose;
    const section = (field, name) => {
      const raw = render(field);
      const html = field === 'showcase' || panels[field] != null ? raw : fillStatus(raw, values, (code, message) =>
        inspected.diagnostics.push({ level: 'warning', code, path: 'presentation.' + field, message }));
      return html.trim() ? `<section class="${name}">${html}</section>` : '';
    };
    const afterSection = section('after', 'xyuno-state-bar');
    const collapsibleAfter = !user && options.pureChat?.enabled && options.pureChat.afterStatus && !options.opening && afterSection.trim();
    const after = collapsibleAfter
      ? `<details class="xyuno-after-collapsed"><summary aria-label="展开状态栏"><span>展开状态栏</span></summary>${afterSection}</details>` : afterSection;
    const replyMarkup = reply.trim() ? replyContainer(reply, options) : '';
    const bodyReply = collapsibleAfter && replyMarkup
      ? `<div class="xyuno-pure-chat-block"><div class="xyuno-pure-chat-reply">${replyMarkup}</div>${after}</div>`
      : replyMarkup + (user ? '' : after);
    const body = (options.showcase === false ? '' : section('showcase', 'xyuno-showcase')) +
      (user || options.before === false ? '' : section('before', 'xyuno-scene-bar')) + bodyReply;
    if (replyBodyOnly) return body;
    const base = baseStyles(options.theme === 'dark' || options.dark === true, Math.max(12, Math.min(24, Number(options.fontSize) || 16)), p.shell || 'none', options.colors, options.typography === 'serif', hasShowcase) +
      '.xyuno-prose[data-xyuno-role="user"]{display:table;margin-left:auto;padding:10px 13px;border-radius:14px;background:var(--surface);color:var(--ink)}';
    // Keep the established scoped specificity/slot aliases for existing rules.
    // Additional sandbox-only rules (animations, fonts, arbitrary decorations)
    // precede that projection and never enter the host document.
    const avatar = options.styles !== false && avatarFrame(authoredCss, 'char');
    const image = avatar && presentationImageUrl(avatar.src, options.externalResources === true);
    const frameCss = image ? `.xyuno-prose:not([data-xyuno-pure-chat]) message:has(>.xyuno-default-avatar){margin-left:48px}.xyuno-prose message>.xyuno-default-avatar{overflow:visible}.xyuno-prose message>.xyuno-default-avatar::after{content:"";pointer-events:none;position:absolute;width:${avatar.size}px;height:${avatar.size}px;left:${avatar.left}px;top:${avatar.top}px;background:url(${JSON.stringify(image)}) center/contain no-repeat}` : '';
    const display = options.styles === false ? '' : displayStyleSource(sourceCss).replace(
      /url\((["']?)\/assets\/(asset_[a-f0-9-]{36})\.(?:woff2?|ttf)\1\)/gi,
      (original, _, id) => {
        const url = approvedImageUrl(options.assetUrls?.[id]);
        return url ? 'url('+JSON.stringify(url)+')' : original;
      });
    const policy = { externalResources: options.externalResources === true, trusted:Object.values(options.assetUrls || {}).flatMap(value=>{
      try {return [new URL(value).origin];} catch {return [];}
    }) };
    // A mapped URL or custom property must obey the same sandbox resource
    // policy as the original rule, including when read from an old snapshot.
    const projection = compiled?.cssA || '';
    const css = options.styles === false ? '' : protectOsControls(runtimeCss(display, policy)) + (projection.includes('url(') ? runtimeCss(projection, policy) : projection) + frameCss;
    return { ...inspected, inlineIsland: !!islandSource, document: isolatedDocument({ body, islandSource, islandEntries: options.islandEntries, base, css: css.replace(/(-?[\d.]+)(?:d|s|l)?vh\b/gi, (_, n) => `calc(var(--xyuno-viewport-height, 640px)*${Number(n) / 100})`) + verticalGuards(css), nonce: options.nonce, channel: options.channel, assetUrls: options.assetUrls, assets: options.assets, workId: options.workId, dark: options.theme === 'dark' || options.dark === true, externalResources: options.externalResources === true }) };
  }
  const collector = diagnosticsCollector(inspected.diagnostics);
  const keys = variableKeys(options.variables, collector);
  const values = options.values === undefined ? presentationInitialValues(options.variables) : options.values;
  const resolve = (key, path) => {
    const value = key === 'char' ? options.character : record(values) && Object.hasOwn(values, key) ? values[key] : undefined;
    if (!primitive(value)) {
      collector.add('warning', 'template_missing_value', path, key === 'char' ? '尚未填写角色名，预览显示为 —。' : `变量 ${key} 尚无可显示的值，预览显示为 —。`);
      return '—';
    }
    return String(value);
  };
  const part = (field, className) => {
    if (options[field] === false || !inspected.presentation[field].trim()) return '';
    const tree = parseFragment(panels[field] ?? inspected.presentation[field]);
    const body = serializeTree(tree.childNodes, { collector, path: `presentation.${field}`, keys, resolve, literalStatusText: panels[field] != null, styles: options.styles !== false, assetUrls: options.assetUrls, unavailableLabel: options.unavailableLabel });
    const html = field === 'showcase' || panels[field] != null ? body : fillStatus(body, values, (code, message) =>
      collector.add('warning', code, 'presentation.' + field, message));
    return `<section class="${className}">${html}</section>`;
  };
  const afterPart = options.after === false ? '' : part('after', 'xyuno-state-bar');
  const collapsibleAfter = options.messageRole !== 'user' && options.pureChat?.enabled && options.pureChat.afterStatus && !options.opening && afterPart.trim();
  const after = collapsibleAfter
    ? `<details class="xyuno-after-collapsed"><summary aria-label="展开状态栏"><span>展开状态栏</span></summary>${afterPart}</details>` : afterPart;
  const reply = replyContainer(conversationProse(options, values), options);
  const bodyReply = collapsibleAfter
    ? `<div class="xyuno-pure-chat-block"><div class="xyuno-pure-chat-reply">${reply}</div>${after}</div>`
    : reply + after;
  const body = (options.showcase === false ? '' : part('showcase', 'xyuno-showcase')) + (options.before === false ? '' : part('before', 'xyuno-scene-bar')) + bodyReply;
  if (replyBodyOnly) return body;
  const dark = options.theme ? options.theme === 'dark' : options.dark === true;
  const fontSize = Number.isFinite(options.fontSize) ? Math.max(12, Math.min(24, options.fontSize)) : 16;
  // A CSS string may legally contain </style>. Escape it before embedding
  // the generated sheet in the HTML raw-text style element. Inline styles
  // instead use ordinary HTML attribute escaping in serializeTree.
  const shell = inspected.presentation.version === 2 ? inspected.presentation.shell || 'none' : 'panel';
  const authorCss = options.styles === false ? '' : compiled ? compiled.cssA.replace(/(-?[\d.]+)(?:d|s|l)?vh\b/gi, (_, n) => `calc(var(--xyuno-viewport-height, 640px)*${Number(n) / 100})`) : displayStyleSource(inspected.presentation.css);
  const base = baseStyles(dark, fontSize, shell, options.colors, options.typography === 'serif', hasShowcase);
  const protectedCss = compiled ? authorCss : protectOsControls(authorCss);
  const styles = (protectedCss + verticalGuards(protectedCss)).replace(/</g, '\\3c ');
  const usedIds = [...inspected.assetIds, ...(inspected.presentation.version === 2 ? proseAssetIds(options.text || '') : [])];
  const cardAssets = presentationAssetVariables(options.assets);
  const cardStyle = 'position:relative!important;display:flow-root!important;writing-mode:horizontal-tb!important' + (cardAssets.style ? ';' + cardAssets.style : '');
  const origins = [...new Set([...usedIds.map((id) => approvedImageUrl(options.assetUrls?.[id])).filter(Boolean).map((url) => new URL(url).origin), ...cardAssets.origins])];
  const fontOrigins = [...new Set([
    ...(styles.match(/https:\/\/[^\s"')]+/g) || []).map((url) => { try { return new URL(url).origin; } catch { return ''; } }).filter(Boolean),
  ])];
  const csp = `default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src https:; font-src ${options.externalResources ? 'https:' : fontOrigins.filter(origin => EXTERNAL_FONT_ORIGINS.has(origin)).join(' ') || "'none'"}; connect-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'`;
  // Keep the measured root in normal flow and make it the containing block
  // for absolute-positioned decorations. Author !important declarations must
  // not move this root onto the iframe viewport via position:absolute/inset:0.
  const document = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${base}</style><style data-xyuno-author>${styles}</style></head><body><main class="xyuno-card" data-card-root data-xyuno-slot="skin" data-theme="${dark ? 'dark' : 'light'}" data-xyuno-work="${escapeHtml(options.workId || 'preview')}" style="${escapeHtml(cardStyle)}">${body}</main></body></html>`;
  return { document, diagnostics: collector.diagnostics, valid: !collector.diagnostics.some((item) => item.level === 'error') };
}
