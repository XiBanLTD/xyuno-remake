import { ref } from 'vue';

export const chapters = ['入门导航', '对话功能', '对话设置', '快捷工具', '消息管理'];
export type Scene = 'discover' | 'detail' | 'chat' | 'settings' | 'tools' | 'commands' | 'messages' | 'myCreation';
type Step = { scene: Scene; chapter: number; target: string; text: string };
const step = (scene: Scene, chapter: number, target: string, text: string): Step => ({ scene, chapter, target, text });
export const steps = [
  step('discover', 0, '.mobile-navigation, .navigation-rail nav', '从这里可以前往发现、消息、创作、卡册和我的。'),
  step('discover', 0, '.mobile-navigation button:first-child, .navigation-rail nav button:first-child', '在「发现」挑故事，到「消息」接着聊。想写自己的故事，就去「创作」。'),
  step('discover', 0, '.discovery-grid', '这里是大家创作的角色和故事。看看哪一张吸引你？'),
  step('discover', 0, '.discovery-grid [data-publication-id], .discovery-grid .discovery-card', '点开封面，可以先看看作品介绍和故事背景。'),
  step('discover', 0, '.discovery-filters', '用标签筛选喜欢的题材。选好后，点一张封面试试。'),
  step('detail', 0, '.story-entry', '选择一条世界线，就能从对应的开场进入故事。'),
  step('chat', 1, '.composer textarea[aria-label="消息输入"]', '在这里写下你想说的话，或者描述一个动作。'),
  step('chat', 1, '.send-action[aria-label="发送消息"]', '写好后点这里发送。看教程时不会替你发送消息。'),
  step('chat', 1, '.conversation-history', '角色的回复会出现在这里。收到回复后，可以用「重说」换个回答，或用「回溯」回到之前的剧情。'),
  step('chat', 2, '.reading-header [aria-label="对话设置"]', '想换模型、调整字号或设置自己的身份？点这里打开会话设置。'),
  step('settings', 2, '.conversation-settings-drawer header', '会话设置都在这个面板里。向下滑动，还能找到面具和存档。'),
  step('settings', 2, '.pure-chat-row', '打开纯聊模式，可以像发消息一样和角色对话。'),
  step('settings', 2, '.session-feature-control', '开启内心 OS 后，角色有时会写出没说出口的想法。'),
  step('settings', 2, '.xyuno-model-panel .model-card, .drawer-row:has(+ .xyuno-model-panel)', '点当前模型展开列表，再点另一个模型即可切换。右上角显示费用。'),
  step('settings', 2, '阅读偏好', '在阅读偏好里调整文字大小，找到舒服的阅读方式。'),
  step('settings', 2, '身份面具', '用面具设定你在故事里的名字和身份，已有剧情会保留。'),
  step('settings', 2, '.drawer-row[aria-controls="session-archives-body"]', '在这里保存剧情节点。恢复存档后，后面的对话不会接入当前剧情。'),
  step('tools', 3, '.composer-tools-sheet .inspiration-heading', '输入框旁的加号可以打开快捷工具栏。'),
  step('tools', 3, '.conversation-tool-grid button:first-child', '打开指令助手，可以用场外指令引导剧情。聊天里只显示正文。'),
  step('commands', 3, '.reader-commands .command-grid', '点一条指令就会随本轮发送，选好再点哦。'),
  step('commands', 3, '.reader-commands .command-controls', '打开管理指令，可以添加、编辑或删除自己的指令。'),
  step('commands', 3, '.composer-polish[aria-label="灵感回复"]', '不知道怎么接话时，点灯泡获取回复灵感，还可以先编辑再发送。'),
  step('chat', 4, '.reading-header [aria-label="返回消息列表"]', '想找回之前的故事？从这里返回消息列表。'),
  step('messages', 4, '.inbox-session .session-row', '点开一条会话，就能接着上次的剧情聊。'),
  step('messages', 4, '.notification-shortcuts [aria-label*="助手"]', '遇到问题时，可以从这里找到芯宇宙 AI 助手。'),
];

export const creatorSteps = [
  step('myCreation', 0, '.creation-tools', '这里是「我的创作」。你可以从四个入口开始做卡。'),
  step('myCreation', 0, '.tool--chat', '只有一个模糊的想法？用「随便聊聊」和 AI 聊几句，它会帮你整理人设和标签。'),
  step('myCreation', 0, '.tool--simple', '想尽快试一试，就用「快速创建」。填上封面、名称和一句话简介就能开始。'),
  step('myCreation', 0, '.tool--pro', '想自己设计角色、故事和美化？选择「复杂创建」。'),
  step('myCreation', 0, '.tool--pro .tool__name', '在「展示信息」填封面和标签，在「角色设定」写人物，在「故事设定」写世界线和开场白。'),
  step('myCreation', 0, '[data-guide-import]', '已有角色卡？可以导入 JSON、XML 或带角色卡数据的 PNG 文件。'),
  step('myCreation', 0, '.studio-creator-apply', '所有用户都可以投稿。想获得创作者标记，可以在这里提交创作说明和 3 至 6 张作品截图。'),
];

// Notices and walkthroughs share a version. Bump only the guide that needs a new introduction.
export const loginRevision = ref(0);
export type Guide = 'discover' | 'creator';
export type Progress = { seen: number[]; closed?: boolean; started?: Scene[] };
const versions = { discover: 1, creator: 1 };
const key = (id: string, kind: Guide) => `xyuno:guide:${kind === 'creator' ? '01' : '00'}:v${versions[kind]}:${id}`;
const noticeKey = (id: string, kind: Guide) => `xyuno:notice:${kind}:v${versions[kind]}:${id}`;
const memory = new Map<string, Progress>();
export function saveGuide(id: string, kind: Guide, state: Progress) {
  memory.set(key(id, kind), state);
  try { localStorage.setItem(key(id, kind), JSON.stringify(state)); } catch { /* Session only. */ }
}
export function readGuide(id: string, kind: Guide): Progress | undefined {
  try {
    const data = JSON.parse(localStorage.getItem(key(id, kind)) || 'null');
    if (Array.isArray(data?.seen)) {
      return { seen: data.seen, closed: data.closed === true, started: Array.isArray(data.started) ? data.started : [] };
    }
  } catch { /* Storage can be disabled. */ }
  return memory.get(key(id, kind));
}

type NoticeStatus = 'pending' | 'shown' | 'read' | 'dismissed';
const notices = new Map<string, NoticeStatus>();
export function setNotice(id: string, kind: Guide, status: NoticeStatus) {
  const name = noticeKey(id, kind);
  notices.set(name, status);
  try { localStorage.setItem(name, status); } catch { /* In-memory fallback. */ }
}
export function noticeStatus(id: string, kind: Guide): NoticeStatus | undefined {
  const name = noticeKey(id, kind);
  try {
    // The original notices were unversioned. Carry their decisions into v1 only.
    const status = localStorage.getItem(name) ?? notices.get(name) ??
      (versions[kind] === 1 ? localStorage.getItem('xyuno:notice:' + kind + ':' + id) : null);
    if (status === 'pending' || status === 'shown' || status === 'read' || status === 'dismissed') return status;
  } catch { return notices.get(name); }
}

// Explicit login only. A reload should resume the current walkthrough.
export function startGuideSession(id: string) {
  for (const kind of ['discover', 'creator'] as const) {
    const status = noticeStatus(id, kind);
    const progress = readGuide(id, kind);
    if (progress?.closed || status === 'dismissed' || status === 'shown') {
      setNotice(id, kind, 'dismissed');
    } else if (status === 'read' || progress?.seen.length || progress?.started?.length) {
      // Keep unseen chapters available, but do not reopen an interrupted section after logout.
      if (progress?.started?.length) {
        const seen = new Set(progress.seen);
        (kind === 'discover' ? steps : creatorSteps).forEach((step, i) => {
          if (progress.started?.includes(step.scene)) seen.add(i);
        });
        saveGuide(id, kind, { seen: [...seen] });
      }
      setNotice(id, kind, 'read');
    } else {
      setNotice(id, kind, 'pending');
    }
  }
  loginRevision.value++;
}
