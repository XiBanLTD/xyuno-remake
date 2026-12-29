import { layoutText, openingForModel } from '../../../../packages/contracts/runtime/opening-layout.mjs';
import { CHAT_INPUT_LIMIT } from '../../../../packages/contracts/runtime/context-policy.mjs';
import { CHARACTER_REPLY_STYLE } from '../../../../packages/contracts/runtime/character-contract.mjs';
import namePinyin from '../defaults/quick-role/name-pinyin.json';
import heroRaw from '../defaults/quick-role/hero-card.html?raw';
import barRaw from '../defaults/quick-role/pre-bar.html?raw';
import specRaw from '../defaults/quick-role/output-spec.txt?raw';
import themeCss from '../defaults/quick-role/theme.css?raw';
import type { RoleCard } from '../../../../packages/contracts/types';
import { creatorMaterials, prepareOpening, renderOpening } from '../../../../packages/contracts/runtime/creator-content.mjs';
import { isPlainOpening } from '../../../../packages/contracts/runtime/semantic-prose.mjs';
import { thinkingPhrases } from '../../../../packages/contracts/runtime/thinking-phrases.mjs';
import { renderLingxinRole } from '../../../../packages/contracts/lingxin/role-prompt-budget.mjs';
import type { RoleTemplate } from '../../../../packages/web-shared/src/services/authoring-budget';
import { compileStatusBars } from '../../../../packages/web-shared/src/services/status-bar-source';
import { resolveQuickContextPolicy } from './quick-context-policy';

// Generated offline with ICU Han-Latin; common polyphonic names use the
// default reading. No model call, remote font or runtime library is needed.
const nameReadings = new Map(Object.entries(namePinyin).flatMap(([sound, chars]) => [...chars].map(char => [char, sound] as const)));
export function creatorNameEn(name: string) {
  return [...name].map(char => (nameReadings.has(char) ? ' ' + nameReadings.get(char) + ' ' : char.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toUpperCase())).join('').replace(/\s+/g, ' ').trim();
}
const object = (v: unknown): Record<string, any> => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
export function cleanCreatorText(value: unknown, limit: number, fallback = ''): string {
  const text = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  return (text.replace(/[<>\r\n\u0000-\u001f]/g, ' ').replace(/\{\{|\}\}/g, '').replace(/\s+/g, ' ').trim() || fallback)
    .slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');
}
const html = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
function inject(template: string, tokens: Record<string, string>, jsonKeys = false) {
  // In the <variables> JSON block, quote and backslash escaping must happen
  // before HTML escaping. A quoted place name must remain valid JSON.
  const out = template.replace(/\{\{(\w+)\}\}/g, (_match, key, offset) => {
    if (!Object.hasOwn(tokens, key)) throw new Error('缺少默认卡片槽位：' + key);
    const value = tokens[key];
    return jsonKeys && offset < template.indexOf('</variables>') ? JSON.stringify(value).slice(1, -1) : html(value);
  });
  if (out.includes('{{')) throw new Error('默认卡片仍有未填槽位。');
  return out;
}

export function creatorInput(role: RoleCard) {
  return { name: role.characterName || role.name, age: role.age, intro: role.introduction || role.subtitle,
    identity: role.identity, personality: role.personality, scenario: role.scenario,
    tags: role.tags, openingRaw: openingForModel(role.opening) };
}
export function hasQuickPresentation(role: RoleCard) {
  return !!role.presentation && Object.values(role.presentation).some(value => value !== undefined && value !== '');
}

export function creatorTokens(draft: RoleCard, result: unknown = {}) {
  const data = object(result), hero = object(data.hero), meta = object(hero.meta), before = object(data.before);
  const name = cleanCreatorText(draft.characterName || draft.name, 12, '未署名');
  const source = creatorInput(draft);
  const c = cleanCreatorText;
  const seed = [name, source.identity, source.intro, source.personality, source.scenario].filter(Boolean).join(' ');
  const cat = /猫|喵/.test(seed);
  const mechanical = /机器人|机械|仿生|机甲/.test(seed);
  const variation = [...seed].reduce((sum, char) => sum + char.codePointAt(0)!, 0) % 3;
  const materials = creatorMaterials(source, data);
  const place = materials.place;
  // Each visible slot adds one fact. Compare after sanitizing/truncating so
  // near-identical punctuation or long responses cannot reintroduce repeats.
  const key = (value: string) => value.normalize('NFKC').replace(/[\p{P}\p{S}\s]/gu, '').toLowerCase();
  const seen = new Set([key(name), key(creatorNameEn(name))]);
  const choose = (value: unknown, limit: number, ...fallbacks: string[]) => {
    for (const candidate of [value, ...fallbacks]) {
      const text = c(candidate, limit);
      const current = key(text);
      const repeats = [...seen].some(previous => previous === current || (Math.min(previous.length, current.length) >= 4 && (previous.includes(current) || current.includes(previous))));
      if (text && !repeats) { seen.add(current); return text; }
    }
    // Exhaustion leaves an empty slot rather than repeating unrelated filler.
    return '';
  };
  const introDefaults = cat ? [
    ['把雨声误认成敲门声。', '只在钟停以后巡逻。', '睡醒先清点窗外的麻雀。'][variation],
    '替陌生人守着一枚旧钥匙。',
    '总把最暖的台阶让出一半。',
    '今晚，空碗里多了一封信。',
  ] : mechanical ? [
    '记得每个人忘掉的日期。', '用一枚旧电池养着花。', '故障时会哼陌生的曲子。', '日志里有明天才到的访客。',
  ] : [
    ['把没寄出的信按天气分类。', '听得出每趟末班车的声音。', '替旧物寻找失散的主人。'][variation],
    '口袋里留着一张单程票。', '每晚都给空椅子留一盏灯。', '今晚，门外响起约定的暗号。',
  ];
  const tokens: Record<string, string> = {
    name, nameEn: c(creatorNameEn(name), 24),
    roleLine: choose(hero.roleLine, 20, c(source.intro || source.identity, 20), cat ? '替雨夜保管秘密的小住客' : mechanical ? '在旧零件里寻找明天' : '替未寄出的信守夜'),
    age: c(draft.age ?? meta.age, 3, '—'),
    role: choose(meta.role, 8, c(source.identity, 8), cat ? '屋檐巡夜员' : mechanical ? '记忆修补师' : '夜行的旅伴'),
    sign: choose(meta.sign, 8, ['雨后', '薄暮', '风起'][variation]),
    backTitle: choose(hero.backTitle, 8, cat ? '爪印之外' : mechanical ? '未删的日志' : '来路的回声'),
    time: c(before.time, 5, ['22:47', '05:16', '19:32'][variation]), place,
    weather: c(before.weather, 6, ['雨将停', '微风', '薄雾'][variation]),
  };
  const intro = [source.intro || source.identity, source.personality, source.scenario];
  for (let i = 0; i < 4; i++) {
    tokens['intro' + (i + 1)] = choose(hero.intro?.[i], 16, c(intro[i], 16), introDefaults[i], ...introDefaults, '门缝里透进一线暖光。');
    tokens['tag' + (i + 1)] = materials.tags[i];
  }
  const rows = cat ? ['用尾巴卷住钥匙，听见脚步才松开。', '不许碰那只缺了角的碗。', '窗边留下的位置，像在等某个人。']
    : mechanical ? ['把路过者的脚步声存成没有名字的音轨。', '那段离线日志没有任何人能删除。', '每次开机，都会多出一秒无法解释的记忆。']
    : ['先递一杯热水，再问你从哪里来。', '抽屉里那封退信，始终没有拆开。', '如果你愿意，可以一起等最后一班车。'];
  const timeline = cat ? ['停电那晚，叼回一枚不属于这栋楼的钥匙。', '有人循着铃声找来，门口却只剩湿脚印。', '那只空碗被悄悄转了方向，朝着一扇旧门。']
    : mechanical ? ['第一次重启后，掌心多出一个手写坐标。', '替陌生人修好收音机，却听见自己的声音。', '收到一条来自报废设备的问候，署名留空。']
    : ['错过最后一班车，捡到一张没有日期的车票。', '替陌生人保管一封信，信封上写着自己的地址。', '熟悉的门铃再次响起，这次门外没有人。'];
  for (let i = 0; i < 3; i++) {
    const row = object(hero.rows?.[i]), entry = object(hero.timeline?.[i]);
    tokens[`row${i + 1}Label`] = choose(row.label, 4, ['习惯', '边界', '邀请'][i], '相处', '约定', '心愿');
    tokens[`row${i + 1}Text`] = choose(row.text, 34, rows[i], ...rows);
    tokens[`tl${i + 1}When`] = choose(entry.when, 8, ['初遇之前', '某个雨夜', '今天傍晚'][i], '去年冬天', '上周', '今晨');
    tokens[`tl${i + 1}Text`] = choose(entry.text, 40, timeline[i], ...timeline);
  }
  tokens.hand = choose(hero.hand, 26, cat ? '别急着叫醒我，梦里还有一条回家的路。' : mechanical ? '如果明天忘了你，请再教我一次你的名字。' : '你可以慢慢说，这盏灯还不会灭。');
  for (let i = 0; i < 5; i++) tokens[`derive${i + 1}`] = materials.hooks[i];
  return tokens;
}

// Pure finalizer: callers acquire AI text beforehand. No model, network,
// persistence or draft mutation occurs here. Manual presentation is untouched.
export function finalizeQuickRole(draft: RoleCard, result: unknown = {}, template?: RoleTemplate): RoleCard {
  const card = structuredClone(draft), rules = object(object(result).text);
  const tokens = hasQuickPresentation(draft) ? undefined : creatorTokens(card, result);
  if (!card.opening?.trim() || (!isPlainOpening(card.opening) && !layoutText(card.opening))) {
    const opening = prepareOpening(creatorInput(card), rules.opening, { polish: !!tokens });
    card.opening = renderOpening(opening, card.characterName || card.name);
  }
  if (!tokens) return card;
  card.characterName ||= card.name;
  card.thinkingPhrases = thinkingPhrases(object(result).thinkingPhrases ?? card.thinkingPhrases);
  card.before = inject(barRaw, tokens, true);
  card.after = '';
  card.statusBarMode = 'unified';
  card.presentation = { version: 2, runtime: 'isolated', shell: 'none', before: '', after: '', showcase: inject(heroRaw, tokens), css: themeCss };
  const compiled = compileStatusBars(card);
  card.presentation.before = compiled.before;
  card.variables = compiled.variables;
  card.outputRules ||= specRaw;
  card.plotRules ||= cleanCreatorText(rules.storyline, 300, `围绕${tokens.name}与玩家的相遇推进故事。沿用现有身份、性格和场景，逐步建立关系；每轮推进一个可见事件，留下一处尚未解答的细节，不替玩家作决定。`);
  card.replyStyle ||= CHARACTER_REPLY_STYLE;
  // Derive the quick creator's defaults from what Lingxin can send, including for an extended card.
  const policy = resolveQuickContextPolicy(renderLingxinRole({ kind: 'character', name: card.name, content: card }, { template }).used);
  if (!policy.ok) throw Object.assign(new Error(policy.reason), { code: 'quick_context_budget' });
  card.contextPolicy = { ...card.contextPolicy,
    recentMessages: card.contextPolicy?.recentMessages ?? policy.recentMessages,
    maxInput: Math.min(CHAT_INPUT_LIMIT, card.contextPolicy?.maxInput ?? policy.maxInput),
    summaryTrigger: card.contextPolicy?.summaryTrigger ?? policy.summaryTrigger,
  };
  return card;
}
