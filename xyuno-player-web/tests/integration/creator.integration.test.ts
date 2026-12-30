// 批 5 创作者 × 真实本地 v1 Client：创作者中心只给已通过审核的创作者，单作品分析只给作者本人，响应只含计数与金额，不含读者与正文。
import { beforeAll, describe, expect, test } from 'bun:test';
import { ApiError } from '../../packages/web-shared/src/services/api';
import { registerPlayer, startClient } from './client-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
let client: Awaited<ReturnType<typeof startClient>>;
let author: Awaited<ReturnType<typeof registerPlayer>>;
let reader: Awaited<ReturnType<typeof registerPlayer>>;
let publication: any;
const SECRET = '简介里的独特正文片段';
beforeAll(async () => {
  client = await startClient('player_creator');
  author = await registerPlayer(client, 'author');
  reader = await registerPlayer(client, 'reader');
}, 120_000);
const failure = async (run: () => Promise<unknown>) => (await run().then(() => undefined, value => value)) as ApiError | undefined;
const admin = (method: string, path: string, body?: unknown, route?: string) => client.fixture.call(method, path, body, { actor: 'root', route: route ?? path.split('?')[0] });
describe('创作者中心', () => {
  test('没有通过审核的创作者读不到中心', async () => {
    const { business } = await author.as();
    const refusal = await failure(() => business.read('/creator/center'));
    expect([refusal?.status, refusal?.code]).toEqual([403, 'permission_denied']);
  }, 120_000);
  test('申请并批准后可读：分成规则尚未发布时是关闭的空汇总，范围与分页参数被检查', async () => {
    const { business } = await author.as();
    const application = await business.write('/creator/applications', 'POST', { statement: '长期创作角色卡' });
    await admin('POST', '/admin/v1/product/creators/' + application.id + '/decision', { status: 'approved' }, '/admin/v1/product/creators/:id/decision');
    const center = await business.read('/creator/center');
    expect(center).toMatchObject({ page: 1, more: false, entries: [], enabled: false, packs: null, works: null, settled: false });
    expect(center.today).toBe(center.start);
    for (const range of ['30d', 'year']) expect((await business.read('/creator/center?range=' + range)).start <= center.today).toBe(true);
    const invalid = await failure(() => business.read('/creator/center?range=week'));
    expect([invalid?.status, invalid?.code]).toEqual([400, 'invalid_range']);
    expect((await business.read('/creator/center?page=3')).entries).toEqual([]);
  }, 120_000);
  test('另一位玩家读不到别人的中心', async () => {
    const { business } = await reader.as();
    expect((await failure(() => business.read('/creator/center')))?.code).toBe('permission_denied');
  }, 120_000);
});
describe('单作品数据分析', () => {
  test('发布并通过审核后，作者读到固定形状的分析；读者与他人得到 404', async () => {
    const { business } = await author.as();
    const work = await business.write('/works', 'POST', { kind: 'character', name: '分析用角色', content: { identity: '测试角色', personality: '平和', opening: '你好', introduction: SECRET, tags: ['甜宠'], categories: ['原创'] } });
    publication = await business.write('/publications', 'POST', { work_id: work.id, visibility: 'public' });
    const before = await failure(() => business.read('/creator/works/' + publication.id + '/analysis'));
    expect([before?.status, before?.code]).toEqual([404, 'not_found']);
    await admin('POST', '/admin/v1/product/reviews/' + publication.review_id + '/decision', { status: 'approved', age_rating: 'general' }, '/admin/v1/product/reviews/:id/decision');
    const report = await business.read('/creator/works/' + publication.id + '/analysis');
    expect(Object.keys(report).sort()).toEqual(['daily', 'end', 'name', 'read_count', 'senders', 'start', 'starters', 'today', 'traced', 'visitors']);
    expect(report).toMatchObject({ name: '分析用角色', read_count: '0', visitors: 0, senders: 0, traced: 0, starters: 0, end: report.today });
    expect(report.daily).toHaveLength(7);
    expect(report.daily.at(-1)).toEqual({ d: report.today, visits: 0, turns: 0, rooms: 0 });
    for (const player of [reader, author]) {
      const { business: other } = await player.as();
      const missing = await failure(() => other.read('/creator/works/nope/analysis'));
      expect([missing?.status, missing?.code]).toEqual([404, 'not_found']);
    }
    const stranger = await failure(() => (async () => (await reader.as()).business.read('/creator/works/' + publication.id + '/analysis'))());
    expect([stranger?.status, stranger?.code]).toEqual([404, 'not_found']);
  }, 120_000);
  test('读者的查看计入当天的访问；响应不含读者账号与作品正文', async () => {
    const reading = (await reader.as()).business;
    await reading.read('/catalog/works/' + publication.id + '/view');
    const { business } = await author.as();
    const report = await business.read('/creator/works/' + publication.id + '/analysis?days=30');
    expect(report.daily).toHaveLength(30);
    expect(report.daily.at(-1).visits).toBe(1);
    expect(report.visitors).toBe(1);
    const text = JSON.stringify(report) + JSON.stringify(await business.read('/creator/center?range=30d'));
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(reader.session.account_id);
  }, 120_000);
  test('周期被检查：只能近 7、30 天或截至今天、最多 366 天的自定义区间，二者不能同时给', async () => {
    const { business } = await author.as();
    const report = await business.read('/creator/works/' + publication.id + '/analysis');
    const path = '/creator/works/' + publication.id + '/analysis';
    for (const query of ['?days=14', '?days=7&from=' + report.start + '&to=' + report.end, '?from=' + report.end, '?from=' + report.end + '&to=' + report.start, '?from=2020-01-01&to=' + report.end]) {
      const refusal = await failure(() => business.read(path + query));
      expect([query, refusal?.status, refusal?.code]).toEqual([query, 400, 'invalid_range']);
    }
    const custom = await business.read(path + '?from=' + report.start + '&to=' + report.end);
    expect([custom.start, custom.end, custom.daily.length]).toEqual([report.start, report.end, 7]);
  }, 120_000);
});
