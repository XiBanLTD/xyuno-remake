import type { ProfileFact, WireMessage } from './types.js';
// Small, deterministic retrieval for confirmed account facts. Authorization is
// enforced by the caller's account-scoped query; this module never reads a DB.
// It is keyword/topic matching, not an embedding or an LLM classifier.
const topics = [
    /饮食|吃|餐|食物|食谱|做饭|烹饪|过敏|忌口|\b(?:food|meals?|diet|allerg\w*|cook\w*)\b/i,
    /健康|身体|医疗|疾病|感冒|医院|用药|过敏|血压|\b(?:health|medical|medicine|allerg\w*)\b/i,
    /工作|职业|公司|创业|职场|\b(?:career|work|jobs?)\b/i,
    /学校|教育|学习|考试|课程|专业|\b(?:education|school|study|learn\w*)\b/i,
    /旅行|旅游|景点|酒店|民宿|度假|\b(?:travel\w*|trips?|hotels?)\b/i,
    /书籍|阅读|读书|小说|文学|作者|书店|\b(?:books?|read\w*|novels?)\b/i,
    /音乐|歌曲|歌手|播客|听歌|\b(?:music|songs?|podcasts?)\b/i,
    /电影|电视|影片|观影|综艺|演员|\b(?:movies?|films?|actors?)\b/i,
    /运动|锻炼|健身|跑步|游泳|骑行|\b(?:sports?|exercise|fitness|swim\w*)\b/i,
    /宠物|猫|狗|\b(?:pets?|cats?|dogs?)\b/i,
    /生日|出生|年龄|几岁|\b(?:birth\w*|age)\b/i,
    /名字|姓名|昵称|称呼|叫什么|\b(?:name|call me)\b/i,
    /家人|家庭|父母|爸爸|妈妈|孩子|朋友|伴侣|\b(?:family|parents?|children|friends?)\b/i,
    /交通|出行|高铁|飞机|座位|\b(?:commute|transport|trains?|flights?)\b/i,
    /购物|买|品牌|价格|衣服|\b(?:shop\w*|buy|brands?|prices?)\b/i,
    /睡眠|作息|起床|熬夜|午睡|\b(?:sleep\w*|wake)\b/i,
];
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const ignored = new Set('用户 我们 你们 他们 自己 喜欢 不喜欢 希望 觉得 最近 今天 可以 什么 一些 一个 怎么 这个 那个 还有 还是 这样 那样 你好 请问 推荐 the and that this with have like would please about'.split(' '));
const normalize = (value: unknown) => String(value || '')
    .normalize('NFKC')
    .toLowerCase();
function words(value: unknown) {
    return new Set([...segmenter.segment(normalize(value))]
        .filter((x) => x.isWordLike && x.segment.length > 1 && !ignored.has(x.segment))
        .map((x) => x.segment));
}
function styleFact(fact: ProfileFact) {
    return (/对话风格|交流方式|回答风格|语言偏好|communication|response.?style|conversation.?style/i.test(fact.category) ||
        (/preference|偏好/i.test(fact.category) &&
            /回答|回复|语气|解释|简短|简洁|详细|respond|reply|concise|brief/i.test(fact.fact)));
}
export function rankProfile(facts: ProfileFact[], { input = '', messages = [] }: {
    input?: string;
    messages?: WireMessage[];
} = {}) {
    // Only fall back for a continuation or a preview/voice request without a known
    // current transcript. An explicit new topic does not inherit the previous one.
    const current = String(input || '').trim();
    const continuation = !current ||
        /^(继续|接着|然后呢|还有呢|再说说|再讲讲|go on|continue)[。.!！?？\s]*$/i.test(current);
    const query = continuation
        ? messages
            .filter((m) => m.active !== false && m.role === 'user')
            .slice(-2)
            .map((m) => m.content)
            .join('\n')
        : current;
    const queryWords = words(query), queryTopics = topics.map((topic) => topic.test(query));
    const deduplicated = new Set<string>();
    const candidates = facts
        .filter((f) => f.status === 'confirmed' && typeof f.fact === 'string' && f.fact.trim())
        .map((f) => {
        const material = `${f.category} ${f.fact}`;
        let overlap = 0;
        for (const word of words(material))
            if (queryWords.has(word))
                overlap++;
        const topicMatch = topics.some((topic, i) => queryTopics[i] && topic.test(material));
        const style = styleFact(f);
        return {
            fact: f,
            score: Math.min(overlap, 5) * 4 + (topicMatch ? 5 : 0) + (style ? 2 : 0),
        };
    })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score ||
        String(b.fact.updated_at || '').localeCompare(String(a.fact.updated_at || '')) ||
        String(a.fact.id).localeCompare(String(b.fact.id)))
        .filter(({ fact }) => {
        const key = normalize(fact.fact).replace(/[\p{P}\s]/gu, '');
        if (deduplicated.has(key))
            return false;
        deduplicated.add(key);
        return true;
    });
    return {
        candidates,
        query_source: continuation ? 'recent_user_messages' : 'current_input',
    };
}
