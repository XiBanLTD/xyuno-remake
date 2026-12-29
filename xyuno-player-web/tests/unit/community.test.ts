// 1-6 社群、客服、举报：玩家端对 v1 分类、未读与已读接口的适配，以及不再向 v1 没有的接口发请求。
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { notificationPages, v1EventCategory } from '../../apps/player-web/src/services/notification-pages';
import { v1UnreadCounts, v1UnreadProbe } from '../../apps/player-web/src/services/v1-unread';
const source = (path: string) => readFileSync(new URL('../../apps/player-web/src/' + path, import.meta.url), 'utf8');
describe('互动消息分类', () => {
  test('V4 的"赞""收藏与关注"映射到 v1 的 likes、follows，其余同名', () => {
    expect(['like', 'collection_follow', 'comments', 'follows', 'system', 'all'].map(v1EventCategory)).toEqual(['likes', 'follows', 'comments', 'follows', 'system', 'all']);
  });
  test('翻页读取按映射后的分类请求', async () => {
    const paths: string[] = [];
    await notificationPages(async path => { paths.push(path); return { items: [], next_cursor: null, unread_count: 0 }; }, 'collection_follow', undefined, '', () => true);
    expect(paths).toHaveLength(1);
    expect(paths[0]).toContain('category=follows');
    expect(paths[0]).not.toContain('collection_follow');
  });
});
describe('未读数', () => {
  test('赞与系统来自收件箱，评论与关注各读一条事件的 unread_count', () => {
    expect(v1UnreadProbe('comments')).toBe('/social/events?limit=1&category=comments');
    expect(v1UnreadCounts({ likes: 2, system: 3 }, { unread_count: 4 }, { unread_count: 5 })).toEqual({ like: 2, collection: 5, discussion: 4, follows: 5, system: 3 });
  });
  test('缺少的值保持 undefined，由调用方拒绝，不用 0 顶替', () => {
    const counts = v1UnreadCounts({ likes: 1 }, undefined, { unread_count: 0 });
    expect(counts.system).toBeUndefined();
    expect(counts.discussion).toBeUndefined();
  });
});
describe('v1 没有的接口不再被调用', () => {
  test('通知已读按类别，不再逐条', () => {
    const text = source('components/MessageNotifications.vue');
    expect(text).not.toContain('read-items');
    expect(text).toContain("'/social/events/read','POST',{category:v1EventCategory(props.category),through_seq:through}");
  });
  test('小助手、徽章、通知领取、消耗疑问工单的调用都在功能开关之后', () => {
    expect(source('components/SupportAssistant.vue')).toContain('if (human) message.status = \'sent\';');
    expect(source('components/WalletChargeQuestion.vue')).toContain('v-if="v1Features.chargeQuestion && eligible"');
    expect(source('views/PersonalView.vue')).toContain('if(!v1Features.badges||');
    expect(source('components/MessageNotifications.vue')).toContain('v-if="v1Features.noticeClaim &&');
    expect(source('App.vue')).toContain('v1Features.sandboxFeedback ?');
  });
  test('客服工单只发 v1 认识的字段：subject、text、attachments', () => {
    const feedback = source('components/FeedbackFloat.vue');
    // 条件字段只在 v1 没有的能力下才会出现（沙盒美化快照、会话诊断）。
    expect(feedback).toContain('...(sandbox.value ? { card_snapshot: snapshot } : {})');
    expect(feedback).toContain('...(includeConversation ? {conversation_id:conversation} : {})');
    expect(source('components/FeedbackFloat.vue')).toContain('if (!current.account.support_attachments) return uploadPortrait(file);');
    expect(source('components/SupportAssistant.vue')).toContain('if (!client?.account.support_attachments) return uploadPortrait(file);');
  });
});
