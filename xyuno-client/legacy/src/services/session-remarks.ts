import { reactive } from 'vue';

const cache = reactive<Record<string, Record<string, string>>>({});
const prefix = 'xinyuzhou2:session-remarks:';
export const SESSION_REMARK_LIMIT = 40;

// Display-only aliases: never replace a session title or model snapshot.
export function useSessionRemarks(account: () => string) {
  function records() {
    const owner = account();
    if (!owner) return {};
    if (!cache[owner]) {
      let values: Record<string, string> = {};
      try {
        const saved = JSON.parse(localStorage.getItem(prefix + owner) || '{}');
        if (saved && typeof saved === 'object' && !Array.isArray(saved))
          values = Object.fromEntries(Object.entries(saved).filter(([, value]) =>
            typeof value === 'string' && value.trim().length > 0 && value.length <= SESSION_REMARK_LIMIT,
          )) as Record<string, string>;
      } catch { /* Invalid cache must not prevent opening conversations. */ }
      cache[owner] = values;
    }
    return cache[owner]!;
  }
  return {
    remark: (id: string) => records()[id] || '',
    title: (session: { id: string; title: string }) => records()[session.id] || session.title,
    set(id: string, input: string) {
      const owner = account();
      if (!owner) throw new Error('请先连接账号后再修改备注。');
      const text = input.trim();
      if (text.length > SESSION_REMARK_LIMIT) throw new Error(`备注最多 ${SESSION_REMARK_LIMIT} 个字符。`);
      const next = { ...records() };
      if (text) next[id] = text;
      else delete next[id];
      try { localStorage.setItem(prefix + owner, JSON.stringify(next)); }
      catch { throw new Error('本机存储不可用，备注未保存，请重试。'); }
      cache[owner] = next;
    },
  };
}
