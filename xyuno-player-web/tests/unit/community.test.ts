// 批 4 社群、客服、举报：玩家端沿用 V4 的互动消息、未读与逐条已读，v1 已提供对应接口。
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { notificationPages } from '../../apps/player-web/src/services/notification-pages';
const source = (path: string) => readFileSync(new URL('../../apps/player-web/src/' + path, import.meta.url), 'utf8');
describe('互动消息分页', () => {
  test('按 V4 的类别名请求，不再做类别映射', async () => {
    const paths: string[] = [];
    await notificationPages(async path => { paths.push(path); return { items: [], next_cursor: null, unread_count: 0 }; }, 'collection_follow', undefined, '', () => true);
    expect(paths).toHaveLength(1);
    expect(paths[0]).toContain('category=collection_follow');
  });
  test('游标必须与最后一条事件的序号一致', async () => {
    const page = { items: [{ seq: 5 }], next_cursor: '4', has_more: false };
    await expect(notificationPages(async () => page, 'like', undefined, '', () => true)).rejects.toThrow('Invalid notification cursor');
  });
});
describe('未读数与逐条已读', () => {
  test('未读数读 /social/inbox?view=summary，不再按类别各读一次事件', () => {
    const text = source('services/message-unread.ts');
    expect(text).toContain("client.inbox('summary'");
    expect(text).toContain('unread?.collection_follow ?? unread?.collection');
    expect(text).not.toContain('v1-unread');
  });
  test('通知已读走逐条 read-items，不再按类别', () => {
    const text = source('components/MessageNotifications.vue');
    expect(text).toContain("'/social/events/read-items','POST',{category:props.category,seqs}");
    expect(text).not.toContain('v1EventCategory');
  });
});
describe('批 4 已开放的入口不再有开关', () => {
  test('徽章、通知领取不再被功能开关挡住', () => {
    expect(source('views/PersonalView.vue')).not.toContain('v1Features.badges');
    expect(source('components/MessageNotifications.vue')).not.toContain('v1Features.noticeClaim');
    expect(source('services/v1-availability.ts')).not.toMatch(/\bbadges:|\bnoticeClaim:/);
  });
  test('评论走 V4 的评论组件，根路径是 v1 的 /catalog/works/:id/comments，没有适配层', () => {
    const text = source('services/discussion.ts');
    expect(text).toContain("'/api/v1/catalog/works/'+props.work+'/comments'");
    expect(text).not.toContain('v1-comments');
  });
});
describe('仍在开关之后的入口', () => {
  test('小助手、消耗疑问工单的调用都在功能开关之后', () => {
    expect(source('components/SupportAssistant.vue')).toContain('if (human) message.status = \'sent\';');
    expect(source('components/WalletChargeQuestion.vue')).toContain('v-if="v1Features.chargeQuestion && eligible"');
    expect(source('App.vue')).toContain('v1Features.sandboxFeedback ?');
  });
  test('客服工单带页面、视口与诊断摘要，附件按消息读取', () => {
    const feedback = source('components/FeedbackFloat.vue');
    expect(feedback).toContain('...(sandbox.value ? { card_snapshot: snapshot } : {})');
    expect(feedback).toContain('...ticketContext()');
    expect(source('components/SupportAssistant.vue')).toContain("dedicated:true,ticket,message");
  });
});
