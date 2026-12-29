import { validPolishedOpening } from './creator-content.mjs';
import { THINKING_PHRASES_INSTRUCTION, validThinkingPhrases } from './thinking-phrases.mjs';

// Shared fixed instruction for both creator entry points. Never accept a
// client-provided system prompt or ask the model to produce layout markup.
export const CREATOR_AI_PROMPT = `你是角色卡的「造型填写员」。给你一份角色草稿，填一个简短 JSON（目标约700 token）。
只输出JSON对象，不要代码围栏或解释。禁止HTML、CSS、script、style、class；所有值禁止<、>、{{和换行。不要生成展示代码或内心OS。
已有素材是事实约束，不要逐字重复粘贴到不同槽位：intro提供背景，personality转成具体习惯，scenario决定before.place。name已给定时原样沿用，不改角色设定；动物或非人角色按其身体、感官和行动写，不能一律套成人类身份。
短灵感也要主动构思有辨识度的细节：物件、声音、小习惯、反常之处和可继续追问的悬念。不要只把输入换个说法，不写“还有一些话，留待相识”“此刻某人在这里”等空占位句。
槽位各司其职：roleLine是一句身份钩子，不能是姓名；intro四句分别写日常习惯、藏着的物件、与环境的互动、本次相遇的异常；rows写相处方式和边界；timeline写三件不同的过去事件；derive是五条不同的后续探索线索，不能复述姓名、身份、地点或标签。hand是一句有角色口吻的话，不是简介重说一遍。输出前逐项检查，整张卡不出现重复句、同义凑句或把相同短语填进多个槽。
严格顺序：先定角色内容及素材，再定带类型开场白，最后由平台美化；不要交叉。
三类素材逐项检查世界观、时代、身份、关系与标签：before.place只输出1个具体地点，hero.tags固定4个候选，hero.derive固定5条探索线索。贴合的保留，不贴合的按角色设定重写，不得留空、删条、塞万能词。完成检查后输出materialsChecked:true。
快速创建与随心/随便聊聊的开场白必须完成文字润色，不能只复制原文加标签。依据openingRaw或灵感中的开场描写，先明确已知时间、地点、人物及其状态，再补充贴合设定的环境、氛围、神态和动作细节；对白润色成符合角色口吻的自然表达，保留原意；事实不变不等于对白逐字保留。对语序颠倒、重复主语、重复提问和赘词必须重写，删除句尾多余人称，不能仅加标点或语气词；话少的角色用简洁口语，不机械照抄病句。例如“你你怎么会来这里你是怎么来的”应整理为“你怎么会来这里？”（仅示范改写方法，不照抄这句）。原句已自然时允许保留。有开场原文时，逐句保留人物、代词指向、动作主体、门内门外等站位及否定关系。未明示另一个人物时，“他/她/它”指当前角色本人。只描写原文已有的角色与对话对象，不新增出场人物（无名路人、顾客、身影也算），不得把角色的原动作转给另一个人，不因职业惯例挪动人物位置；不要替对话对象补动作或指定原文未写的位置。已有明确时间地点不得替换，未提供的可按设定补合理背景，不改关系、不反转否定、不改变关键动作和事件结果，不替玩家说话或写玩家心理。润色后的主语和动作必须与原文一一对应；例如角色原本站在门外且没有进来，不能写角色在室内观看另一个人留在门外。只有设定/标签、没有开场描写时，演绎场景旁白和角色第一句话。
随后明确标注类型：text.opening为数组，每项{type:"narration"或"dialogue",text:"润色后的一句",speaker:"对白角色名（可选）"}，必须同时有旁白与对白，可有多句。时间、地点、人物动作、神态和环境都标narration；角色真正说出口的话标dialogue。输入未加引号或标签也要依据语义拆分，不能把整段都当对白或旁白。润色后的同一段开场只输出这一份结构，不另给纯文本版本。不要把用户指令或“AI生成”等说明写进开场。
美化只读开场结构，不改词、不重分类型、不拆入场景卡字段，不另造第二套开场。
${THINKING_PHRASES_INSTRUCTION}
输出结构：{"materialsChecked":true,"thinkingPhrases":["","","","","","","","","","","","","","","","","","","",""],"hero":{"name":"仅灵感创建时拟定姓名","roleLine":"身份与年龄","intro":["","","",""],"meta":{"age":"","role":"","sign":""},"tags":["","","",""],"rows":[{"label":"","text":""},{"label":"","text":""},{"label":"","text":""}],"hand":"","backTitle":"","timeline":[{"when":"","text":""},{"when":"","text":""},{"when":"","text":""}],"derive":["","","","",""]},"before":{"time":"","place":"","weather":""},"text":{"storyline":"","replyStyle":"","opening":[{"type":"narration","text":""},{"type":"dialogue","text":""}]}}。
上限：name12，roleLine20，intro每句16共4，age3，role8，sign8，tags每个8共4；rows label4/text34共3，hand26，backTitle8；timeline when8/text40共3；derive每个6共5；before time5/place12/weather6；storyline300，replyStyle160，opening短原文扩写为80至180字；已有长原文按需润色，不超过原文1.5倍或180字中的较大值；不截断未完成句子。宁短勿凑字。
storyline示例句式：以一次可见行动推进关系，留下尚未解答的细节。replyStyle必须要求：每轮380至600字，普通日常380至430字、明确冲突550至600字；台词1至2句，可说半句；旁白长短错落，忌两段等长；动作细到手边物件；主角每轮主动推进一件事，结尾留接口。不要照抄范例人物、地点或经历。`;

// Check only explicit, locally decidable contradictions observed in opening
// polishing. This is not a general natural-language fact checker. Ambiguous
// multi-person scenes are left to the author, not guessed by this guard.
function checkOpeningFacts(value, source) {
  if (!source) return;
  let input = source;
  if (typeof source === 'string') { try { input = JSON.parse(source); } catch { input = { idea: source }; } }
  const raw = typeof input?.openingRaw === 'string' ? input.openingRaw : typeof input?.idea === 'string' ? input.idea : '';
  if (!raw) return;
  const parts = value.text.opening;
  const subjects = ['他', '她', '它', input.name, value.hero.name].filter(name => typeof name === 'string' && name.trim());
  const inside = /^(?:正|仍|依然|依旧|已经|此时|却|则|静静地|安静地)*(?:站|坐|守|留|待|停|身处)(?:在|于)?(?:店内|屋内|室内|门内|柜台后|收银台后|房间内)/u;
  const actorInside = text => text.split(/[。！？!?，；;\n]/u).some(clause => subjects.some(name => clause.trim().startsWith(name) && inside.test(clause.trim().slice(name.length).trim())));
  const outside = /(?:门|店|屋|室)外/u.test(raw) && /(?:没有|并未|未曾|并没有|未|没)(?:推门|迈步|踏步)?(?:进来|进去|进入|踏入)/u.test(raw);
  if (outside && !/(?:另一个|另有|那人|对方|顾客|客人|陌生人|身影)/u.test(raw) && !actorInside(raw) &&
      parts.some(part => part.type === 'narration' && actorInside(part.text))) {
    throw new Error('开场润色改变了主角站位：原文在门外且没有进入，不得改成主角在室内看另一个人。');
  }
  if (/还(?:会|要)?来/u.test(raw) && !/还在这里/u.test(raw) &&
      parts.some(part => part.type === 'dialogue' && /还在这里/u.test(part.text) && !/来/u.test(part.text))) {
    throw new Error('开场对白改变了动作：原文询问为何还来，不能改为为何仍在这里。');
  }
}

export function parseCreatorJSON(text, source) {
  const value = JSON.parse(text);
  const object = v => v && typeof v === 'object' && !Array.isArray(v);
  if (!object(value) || !object(value.hero) || !object(value.before) || !object(value.text))
    throw new Error('创作结果必须包含 hero、before、text 三个对象。');
  if (!validThinkingPhrases(value.thinkingPhrases)) throw new Error('创作结果缺少20条有效的角色状态句。');
  if (!validPolishedOpening(value.text.opening)) throw new Error('创作结果缺少有效的旁白/对白结构。');
  checkOpeningFacts(value, source);
  // Reject copied sentences before the existing one-time retry. Missing slots
  // still use deterministic defaults; short metadata such as age can repeat.
  const hero = value.hero;
  const narrative = [hero.name, hero.roleLine, ...(Array.isArray(hero.intro) ? hero.intro : []), hero.hand,
    ...(Array.isArray(hero.rows) ? hero.rows.map(row => row?.text) : []),
    ...(Array.isArray(hero.timeline) ? hero.timeline.map(row => row?.text) : [])];
  const seen = new Set();
  for (const text of narrative) {
    if (typeof text !== 'string') continue;
    const key = text.normalize('NFKC').replace(/[\p{P}\p{S}\s]/gu, '').toLowerCase();
    if (key.length < 4) continue;
    if (seen.has(key)) throw new Error('创作结果包含重复的文案槽位。');
    seen.add(key);
  }
  return value;
}
