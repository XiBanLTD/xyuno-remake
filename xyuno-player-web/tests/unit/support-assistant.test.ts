import { describe, expect, test } from 'bun:test';
import { assistantReply, awaitAssistantReply } from '../../apps/player-web/src/services/support-assistant';
const task = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const caught = async (run: () => Promise<unknown>) => (await run().then(() => undefined, value => value)) as any;
describe('客服小助手任务读取', () => {
  test('完成的任务取回复正文，协议标记被清洗', async () => {
    expect(await assistantReply(task({ task_status: 'completed', result: { text: '先试试重新登录。' } }), false)).toBe('先试试重新登录。');
    expect(await assistantReply(task({ task_status: 'completed', result: { text: '<message speaker="小助手">你好</message>' } }), true)).toBe('你好');
  });
  test('处理中不是结束，也不是未知：带 waiting 标记，等待方继续读同一个键', async () => {
    for (const state of ['queued', 'running', 'awaiting_upstream']) expect((await caught(() => assistantReply(task({ task_status: state }), true))).waiting).toBe(true);
  });
  test('失败、取消、过期是终态；完成但没有正文也是终态；未知状态只能稍后查询', async () => {
    expect((await caught(() => assistantReply(task({ task_status: 'failed', error: { message: '内容安全检查未通过' } }), true)))).toMatchObject({ terminal: true, message: '内容安全检查未通过' });
    expect((await caught(() => assistantReply(task({ task_status: 'expired' }), true))).terminal).toBe(true);
    expect((await caught(() => assistantReply(task({ task_status: 'completed', result: {} }), true))).terminal).toBe(true);
    expect((await caught(() => assistantReply(task({ task_status: 'unknown' }), true))).lookupUnavailable).toBe(true);
  });
  test('提交被拒的原因：4xx 是终态，409 与 5xx 不是；查询时 404 说明暂未查到', async () => {
    expect((await caught(() => assistantReply(task({ error: { code: 'invalid_request', message: '请提交有效的客服对话。' } }, 400), false))).terminal).toBe(true);
    expect((await caught(() => assistantReply(task({ error: { code: 'idempotency_conflict' } }, 409), false))).terminal).toBeUndefined();
    expect((await caught(() => assistantReply(task({}, 503), false))).terminal).toBeUndefined();
    expect((await caught(() => assistantReply(task({ error: { code: 'not_found' } }, 404), true))).lookupUnavailable).toBe(true);
  });
  test('等待到完成为止；调用方的信号结束等待而不结束任务', async () => {
    const states = [{ task_status: 'queued' }, { task_status: 'running' }, { task_status: 'completed', result: { text: '好了' } }];
    let reads = 0;
    expect(await awaitAssistantReply(async () => task(states[reads++]), new AbortController().signal, 1)).toBe('好了');
    expect(reads).toBe(3);
    const stop = new AbortController();
    const waiting = caught(() => awaitAssistantReply(async () => { setTimeout(() => stop.abort(new DOMException('stopped', 'AbortError')), 5); return task({ task_status: 'running' }); }, stop.signal, 50));
    expect((await waiting).name).toBe('AbortError');
  });
});
