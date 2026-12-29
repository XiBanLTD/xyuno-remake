import { parseFragment, serializeOuter, type DefaultTreeAdapterTypes } from 'parse5';
import { characterNameOf, characterExtensionsPrompt } from '../../../contracts/runtime/character-contract.mjs';
import { appendLingxinReplyLength, lingxinRoleFields, renderLingxinRole, LINGXIN_ROLE_LIMIT, type LingxinRoleField } from '../../../contracts/lingxin/role-prompt-budget.mjs';
import { dialogueMode, replyLengthPrompt } from '../../../contracts/runtime/pure-chat.mjs';
import { statusPromptRule } from '../../../contracts/runtime/status-bar-rules.mjs';
import type { RoleCard, Session } from '../../../contracts/types';

const legacyFooter = '\n以自然段输出，角色对白与叙述用空行区分，不写“旁白”标签。尊重用户行动，不替用户决定。';

function legacyRoleBody(r: RoleCard, projected: boolean, currentPacing = true) {
  return [
    `你扮演${characterNameOf(r)}。`,
    projected ? statusPromptRule(r, 'before') : r.before,
    `身份：${r.identity}`,
    `性格与表达：${r.personality}`,
    `相遇情境：${r.scenario}`,
    projected ? statusPromptRule(r, 'after') : r.after,
    characterExtensionsPrompt(r, { currentPacing }),
  ].filter(Boolean).join('\n');
}

export function localRoleFields(r: RoleCard) {
  const fields = lingxinRoleFields(r);
  const player = characterExtensionsPrompt({ player: r.player });
  if (player) fields.splice(1, 0, ['玩家默认设定', player, '']);
  return fields;
}

export function rolePrompt(r: RoleCard, pureChat?: RoleCard['pureChat'], innerOs = r.innerOs !== false) {
  return renderLingxinRole(r, { fields: localRoleFields(r), pureChat, innerOs }).text;
}

// Old local sessions kept a frozen prompt, but only the rendering half of
// the role snapshot. Never replace that prompt with an edited character.
export function localSessionPrompt(s: Session, current?: RoleCard, limit: number = LINGXIN_ROLE_LIMIT, voice = !!s.audio): string {
  const prompt = s.prompt;
  if (s.kind !== 'role') return voice ? prompt : appendLingxinReplyLength(prompt, undefined, limit);
  const frozen = s.roleSnapshot;
  const render = (fields: LingxinRoleField[], cardType = frozen?.cardType) => renderLingxinRole({ ...frozen, cardType }, {
    fields, mode: voice ? 'voice' : 'text', pureChat: s.chatOptions, innerOs: frozen?.innerOs !== false && s.innerOs !== false, limit,
  }).text;
  if (frozen?.promptFields) return render(frozen.promptFields.filter(([label]) => label !== '开场白'));

  // Previous versions saved the author fields and the platform footer as one
  // string. Update only that footer; the work may have been edited or deleted.
  const footer = prompt.lastIndexOf(legacyFooter);
  const body = footer < 0 ? prompt : prompt.slice(0, footer);
  const cardType = body.includes('\n【多角色卡｜主角清单｜') ? 'multi' : frozen?.cardType;
  if (footer >= 0 && current?.id === s.contentId && legacyRoleBody(current, !!s.projectedStatusPrompt) === body)
    return render([['角色设定', legacyRoleBody(current, true, voice), '']], cardType);
  if (!s.projectedStatusPrompt && body.includes('<')) checkFrozenBars(body, frozen);
  if (footer >= 0) return render([['角色设定', body, '']], cardType);
  const mode = dialogueMode(frozen, { pureChat: s.chatOptions });
  return voice || prompt.includes(replyLengthPrompt(mode)) ? prompt : appendLingxinReplyLength(prompt, mode, limit);
}

function checkFrozenBars(prompt: string, frozen: Session['roleSnapshot']) {
  const bars = [frozen?.presentation?.before, frozen?.presentation?.after].filter((v): v is string => !!v?.trim());
  const keys = Object.keys(frozen?.variables || {});
  if (!bars.length && (!keys.length || !prompt.toLowerCase().includes('<variables'))) return;

  // DOM serialization can normalize quoting/case when saving the compiled
  // status bar. Compare element trees, not just their original source bytes.
  const frozenElements = new Set(bars.flatMap(bar => parseFragment(bar).childNodes
    .filter(node => 'tagName' in node).map(node => serializeOuter(node))));
  const pending: DefaultTreeAdapterTypes.ChildNode[] = [...parseFragment(prompt).childNodes];
  while (pending.length) {
    const node = pending.pop()!;
    if (!('tagName' in node)) continue;
    let declaration = false;
    if (node.tagName === 'variables' && node.childNodes.length === 1 && 'value' in node.childNodes[0]) {
      try {
        const value = JSON.parse(node.childNodes[0].value);
        declaration = !!value && typeof value === 'object' && !Array.isArray(value) &&
          Object.keys(value).some(key => keys.includes(key) && value[key]?.type === frozen?.variables?.[key]?.type);
      } catch { /* Literal protocol examples are not a saved declaration. */ }
    }
    if (declaration || frozenElements.has(serializeOuter(node)))
      throw new Error('此旧本地会话的提示词含状态栏展示代码，无法在保留原设定的前提下分离。请从作品新建会话；原记录仍可查看。');
    pending.push(...node.childNodes);
  }
}
