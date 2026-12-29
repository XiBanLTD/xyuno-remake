import {promptVariableGroups} from './card-prompt-variables.mjs';
import {cardFields,maskFields} from '../runtime/lumeow-layout.mjs';

const labels = Object.fromEntries([
  ...Object.entries(cardFields).map(([name,key])=>['card.'+key,name]),
  ...Object.entries(maskFields).map(([name,key])=>['user.'+key,name]),
  ['card.prompt','主提示词'],['card.characterName','角色名称'],['card.openingReference','开场白-正文'],
  ['card.postHistoryInstruction','后置指令'],['user.input','玩家输入'],
]);
const paths = {};
export const lingxinSlotGroups = {};
for (const [group,source] of [['平台','平台'],['用户','用户'],['角色','角色卡']]) {
  lingxinSlotGroups[group] = Object.entries(promptVariableGroups[source])
    .filter(([key])=>!['card.selectedChapter','card.cast'].includes(key))
    .map(([key,label])=>{
      const name=labels[key] ?? label;
      paths[name]=key;
      return name;
    });
}
const runtimePaths={'会话摘要':'summary.text','启用记忆':'conversation_memories','玩家面具':'persona','状态字段':'state.variables'};
lingxinSlotGroups['平台'].push('会话摘要','启用记忆','状态字段');
lingxinSlotGroups['用户'].unshift('玩家面具');
export const lingxinSlotSources={...paths,...runtimePaths};
export function normalizeLingxinReferences(template) {
  const expand=text=>text.replace(/\{\{([^{}]+)\}\}/gu,(token,key)=>{
    if(Object.hasOwn(paths,key)) return '${'+paths[key]+'}';
    if(Object.hasOwn(runtimePaths,key)) return '${lingxin.'+key+'}';
    return token;
  });
  const next={...template,intro:expand(template.intro),outro:expand(template.outro)};
  if(template.texts) next.texts=Object.fromEntries(Object.entries(template.texts).map(([k,v])=>[k,expand(v)]));
  if(template.layers) next.layers=template.layers.map(layer=>({...layer,content:expand(layer.content)}));
  return next;
}
