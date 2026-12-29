<script setup lang="ts">
import {ref,onMounted} from 'vue';
import {Copy} from '@lucide/vue';

const props=defineProps<{preview:(sample:object)=>Promise<{messages:{role:string;content:string}[]}>}>();
const messages=ref(''),error=ref('');
const token=(key:string)=>'${'+key+'}';
async function load() {
  try {
    const card=Object.fromEntries(['characterName','prompt','postHistoryInstruction','identity','gender','description','personality','scenario',
      'age','storyTitle','plotRules','replyStyle','outputRules','before','after'].map(k=>[k,token('card.'+k)]));
    const persona=Object.fromEntries(['name','gender','description'].map(k=>[k,token('user.'+k)]));
    const result=await props.preview({
      conversation:{model:'qwen3.7-plus',revision:1,work_snapshot:{kind:'character',name:card.characterName,
        content:{...card,supportingRoles:[{name:token('card.supportingRoles')}],variables:{example:{type:'string',mutable:true,default:''}}}},
        persona_snapshot:persona,chat_options:{}},
      state:{variables:{example:token('state.example')}},
      summary:{text:token('summary.text'),covered_through_seq:0},
      memories:[{enabled:true,text:token('conversation_memories')}],
      messages:[{role:'assistant',seq:1,content:token('card.openingReference')},
        {role:'user',seq:2,content:token('history.user')},{role:'assistant',seq:3,content:token('history.assistant')}],
      input:token('user.input'),stream:false
    });
    messages.value=result.messages.map(m=>m.role+' · content\n'+m.content).join('\n\n');
  } catch(e){error.value=e instanceof Error ? e.message : '请求预览失败。';}
}
async function copy(){try{await navigator.clipboard.writeText(messages.value);}catch{error.value='浏览器未允许复制。';}}
onMounted(load);
</script>
<template>
  <section class="stack">
    <div class="toolbar"><span>剧情模式 · 变量位置示例</span><button type="button" class="quiet" :disabled="!messages" @click="copy"><Copy :size="15"/> 复制全文</button></div>
    <p v-if="error" role="alert">{{error}}</p>
    <pre v-else-if="messages" aria-label="灵芯完整拼接" tabindex="0"><template v-for="(part,i) in messages.split(/(\$\{[^{}\n]+\})/gu)" :key="i"><mark v-if="i%2">{{part}}</mark><template v-else>{{part}}</template></template></pre>
    <span v-else role="status">正在加载模板…</span>
  </section>
</template>
<style scoped>
pre{margin:0;padding:.8rem;max-height:36rem;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid var(--line);border-radius:.5rem;font:inherit;line-height:1.65}
mark{background:rgba(130,112,235,.22);color:inherit}
</style>
