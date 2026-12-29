import type { Story, Workspace } from '../../contracts/types';
import { appPath } from './paths';
const at = '2026-10-10T00:00:00.000Z';
export const builtInStories: Story[] = [
  {
    id: 'train',
    name: '逃生：雪夜列车',
    subtitle: '风雪封住了来路，故事才刚刚开始。',
    introduction:
      '一只来历不明的陶罐，一列穿行雪夜的火车。你将作为普通乘客，在细微的异样中作出自己的判断。',
    tags: ['悬疑', '列车', '生存'],
    cover: appPath('/artwork/train/cover.webp'),
    opening:
      '窗外的雪越来越密。\n\n你把行李推到上铺，听见下方传来瓷器轻轻碰撞的声音。那对夫妻正把一个裹着红布的陶罐放好，女人不停地抓着手背。\n\n列车广播说，距离下一站还有两个小时。\n\n“同学，要不要吃点特产？”男人抬起头，朝你笑了笑。',
    prompt:
      '你主持互动小说《逃生：雪夜列车》。地点是一列雪夜行驶的普通列车；夫妻携带陶罐，妻子手背异常。缓慢揭示悬疑，通过可观察线索让玩家判断；不要替玩家行动，不擅自赋予超能力。每次用四至六个自然段写一个完整小场景，在适合玩家行动之处停下。对白自然，不标注旁白，不生成选项或系统说明。',
    castIds: [],
    chapters: [
      {
        id: 'train-start',
        title: '第一话 · 风雪来客',
        text: '',
        updatedAt: at,
      },
    ],
    updatedAt: at,
    builtIn: true,
  },
  {
    id: 'changsheng',
    name: '修仙模拟器：长生',
    subtitle: '一百二十年，够不够再活一次。',
    introduction:
      '闭关三十年后，你带着旧剑来到落霞渡口。寿元、修行与相逢，会在每一次选择之后留下不同的刻度。',
    tags: ['仙侠', '人生', '自由探索'],
    cover: appPath('/artwork/changsheng/cover.webp'),
    opening:
      '九月初三。落霞渡口，江上有雾。\n\n“这条江，一年只渡一次活人。”船夫把篙撑进水里。\n\n你握住旧剑的剑柄。三十年的闭关，换来一百二十年的寿元。岸上四个素不相识的人，也在等这条船。\n\n白衣人合上手里的册子，给你让出一小块干燥的船板。\n\n“怎么称呼？”',
    prompt:
      '主持仙侠互动文游《长生》。玩家闭关三十年后下山，尚余一百二十年寿元。故事从落霞渡口和四位陌生同行者开始，保持含蓄、有人情味的仙侠文风。以事件和人物交流推进，遵守玩家决定；不随意增长能力或替玩家选择。每次四至六段完整正文，停在一个可行动的时刻，不输出数值面板、选项列表或JSON。',
    castIds: [],
    chapters: [
      {
        id: 'changsheng-start',
        title: '第一话 · 渡口',
        text: '',
        updatedAt: at,
      },
    ],
    updatedAt: at,
    builtIn: true,
  },
  {
    id: 'hogwarts',
    name: '霍格沃兹模拟器',
    subtitle: '让城堡记得，你来过的这一年。',
    introduction:
      '从七年级转学生的身份出发，在礼堂、图书馆与古老走廊之间，写下属于你的校园经历。',
    tags: ['魔法', '校园', '探索'],
    cover: appPath('/artwork/hogwarts/cover.webp'),
    opening:
      '礼堂里漂浮着数百支蜡烛。\n\n“今年唯一的七年级转学生。”教授翻过羊皮纸，向你示意。\n\n四张长桌之间的议论渐渐安静。高台上的分院帽微微动了一下，仿佛正在等你。\n\n“先告诉我你的名字，”教授说，“还有，你希望在这里找到什么。”',
    prompt:
      '主持魔法校园互动文游。玩家是霍格沃兹七年级转学生，经历分院、课程、探索和朋友关系。遵循魔法世界基本设定，以具体场景和人物互动推进。不要替玩家决定身份、行动或感情。每次三至六个自然段，旁白与对白分段，不写旁白标签，结尾等待玩家行动，不额外生成选项。',
    castIds: [],
    chapters: [
      {
        id: 'hogwarts-start',
        title: '第一话 · 分院之夜',
        text: '',
        updatedAt: at,
      },
    ],
    updatedAt: at,
    builtIn: true,
  },
];
export function emptyWorkspace(): Workspace {
  return {
    version: 2,
    roles: [],
    stories: structuredClone(builtInStories),
    sessions: [],
    masks: [],
    memories: [],
    albums: [],
    collections: [],
    drafts: {},
    profile: {
      name: '旅人',
      bio: '在另一个世界，遇见另一种可能。',
      avatar: '✧',
    },
    preferences: {
      hue: 345,
      saturation: 40,
      mode: 'dark',
      fontSize: 15,
      glass: 37.5,
      replyHints: false,
      quickInput: true,
      reducedMotion: false,
      tilt: false,
      background: '',
    },
  };
}
