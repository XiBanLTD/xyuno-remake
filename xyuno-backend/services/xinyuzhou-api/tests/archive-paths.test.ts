import test from 'node:test';
import assert from 'node:assert/strict';
import { archivedUserWritePath, publicationViewPath, generatedResultsPath } from '../src/api/cases/archive-paths.js';

// 每条路径的期望值来自迁移前写在 application.ts、case-delivery.ts 里的原正则。
// 匹配对象是未解码的 url.pathname：编码字符不会被还原，查询串不属于输入。
const table: Array<{ name: string; pattern: RegExp; source: string; matches: string[]; rejects: string[] }> = [
    {
        name: 'archivedUserWritePath',
        pattern: archivedUserWritePath,
        source: String.raw`^(?:\/api\/v1\/(?:publications|works|creator|reports|support\/tickets|growth\/activities|commerce\/withdrawals|account\/deactivation))(?:\/|$)`,
        matches: [
            '/api/v1/publications', '/api/v1/works', '/api/v1/creator', '/api/v1/reports', '/api/v1/support/tickets', '/api/v1/growth/activities', '/api/v1/commerce/withdrawals', '/api/v1/account/deactivation',
            // 末尾斜杠与更深的路径
            '/api/v1/publications/', '/api/v1/publications/abc', '/api/v1/works/abc/publish', '/api/v1/creator/profile', '/api/v1/support/tickets/42/messages', '/api/v1/growth/activities/a/join',
            '/api/v1/commerce/withdrawals/', '/api/v1/account/deactivation/confirm',
            // 前缀之后的双斜杠、编码字符不影响匹配
            '/api/v1/publications//', '/api/v1/publications//x', '/api/v1/works///', '/api/v1/publications/%2F', '/api/v1/publications/..%2F..', '/api/v1/publications/%E4%BD%9C%E5%93%81', '/api/v1/support/tickets//1',
        ],
        rejects: [
            // 前缀相似
            '/api/v1/publicationsX', '/api/v1/publications-1', '/api/v1/worksheet', '/api/v1/creators', '/api/v1/creator2', '/api/v1/report', '/api/v1/reportsX', '/api/v1/support', '/api/v1/support/', '/api/v1/support/ticketsX',
            '/api/v1/support/tickets-1', '/api/v1/growth', '/api/v1/growth/activitiesx', '/api/v1/commerce', '/api/v1/commerce/withdrawalsx', '/api/v1/account', '/api/v1/account/deactivationX', '/api/v1/account/deactivation-x',
            // 前缀位置的双斜杠与编码字符
            '/api/v1//publications', '//api/v1/publications', '/api//v1/publications', '/api/v1/publications%2Fabc', '/api/v1/%70ublications', '/api/v1/support%2Ftickets', '/api/v1/support/tickets%2F1', '/api/v1/works%2Fx',
            // 大小写、版本、前后缀
            '/api/v1/Publications', '/API/V1/publications', '/api/V1/publications', '/api/v2/publications', '/api/publications', '/publications', '/x/api/v1/publications', '/api/v1/x/publications', ' /api/v1/publications',
            '/api/v1/publications ', '/api/v1/publications\n', '/api/v1/publications\r', '/api/v1/publications?x=1', '/api/v1/publications#x',
            // 其他入口与空值
            '/admin/v1/product/reviews', '/api/v1/catalog/works/abc/view', '/api/v1/me/generated-results', '/api/v1/', '/api/v1', '/api', '/', '',
        ],
    },
    {
        name: 'publicationViewPath',
        pattern: publicationViewPath,
        source: String.raw`^\/api\/v1\/catalog\/works\/[^/]+\/view\/?$`,
        matches: [
            '/api/v1/catalog/works/abc/view', '/api/v1/catalog/works/abc/view/', '/api/v1/catalog/works/1/view', '/api/v1/catalog/works/a-b_c.d/view',
            // 编码字符留在同一段内，包括编码后的斜杠
            '/api/v1/catalog/works/%E4%BD%9C%E5%93%81/view', '/api/v1/catalog/works/a%2Fb/view', '/api/v1/catalog/works/a%20b/view', '/api/v1/catalog/works/a b/view', '/api/v1/catalog/works/./view', '/api/v1/catalog/works/../view',
            '/api/v1/catalog/works/%2e%2e/view', '/api/v1/catalog/works/view/view',
        ],
        rejects: [
            // 空段、多段、双斜杠、多个末尾斜杠
            '/api/v1/catalog/works//view', '/api/v1/catalog/works/abc/def/view', '/api/v1/catalog/works/abc//view', '/api/v1/catalog/works/abc/view//', '/api/v1/catalog//works/abc/view', '/api/v1//catalog/works/abc/view',
            '//api/v1/catalog/works/abc/view', '/api/v1/catalog/works/abc/view/x', '/api/v1/catalog/works/abc/view/abc',
            // 缺段与相似段
            '/api/v1catalog/works/abc/view', '/api/v1/catalogworks/abc/view', '/api/v1/catalog/worksabc/view',
            '/api/v1/catalog/works/view', '/api/v1/catalog/works/abc', '/api/v1/catalog/works/abc/', '/api/v1/catalog/works', '/api/v1/catalog/works/', '/api/v1/catalog/works/abc/views', '/api/v1/catalog/works/abc/viewX', '/api/v1/catalog/works/abc/preview',
            // 编码后的结构字符不会被还原
            '/api/v1/catalog/works/abc%2Fview', '/api/v1/catalog/works/abc/%76iew', '/api/v1/catalog%2Fworks/abc/view', '/api/v1/catalog/works/abc/view%2F',
            // 大小写、版本、前缀、查询串、换行
            '/api/v1/catalog/works/abc/View', '/api/v1/Catalog/works/abc/view', '/api/v1/catalog/Works/abc/view', '/API/V1/catalog/works/abc/view', '/api/v2/catalog/works/abc/view', '/catalog/works/abc/view', '/x/api/v1/catalog/works/abc/view',
            '/api/v1/catalog/works/abc/view?x=1', '/api/v1/catalog/works/abc/view#x', '/api/v1/catalog/works/abc/view\n', ' /api/v1/catalog/works/abc/view', '/api/v1/catalog/works/abc/view ',
            // 其他入口与空值
            '/api/v1/me/generated-results', '/api/v1/publications/abc/view', '/api/v1/', '/',
            '',
        ],
    },
    {
        name: 'generatedResultsPath',
        pattern: generatedResultsPath,
        source: String.raw`^\/api\/v1\/me\/generated-results\/?$`,
        matches: ['/api/v1/me/generated-results', '/api/v1/me/generated-results/'],
        rejects: [
            // 多个末尾斜杠、子路径、双斜杠
            '/api/v1/me/generated-results//', '/api/v1/me/generated-results/x', '/api/v1/me/generated-results/x/', '/api/v1/me//generated-results', '/api/v1//me/generated-results', '//api/v1/me/generated-results',
            // 编码字符不会被还原
            '/api/v1/me/generated-results%2F', '/api/v1/me/generated%2Dresults', '/api/v1/me/generated-resu%6Cts', '/api/v1%2Fme/generated-results', '/api/v1/me%2Fgenerated-results',
            // 相似段
            '/api/v1/me/generated-result', '/api/v1/me/generated-resultss', '/api/v1/me/generated-results2', '/api/v1/me/generated_results', '/api/v1/me/generatedresults', '/api/v1/me/generated', '/api/v1/me', '/api/v1/me/',
            // 大小写、版本、前缀、查询串、换行
            '/api/v1/me/Generated-Results', '/api/v1/ME/generated-results', '/API/V1/me/generated-results', '/api/v2/me/generated-results', '/me/generated-results', '/x/api/v1/me/generated-results',
            '/api/v1/me/generated-results?x=1', '/api/v1/me/generated-results#x', '/api/v1/me/generated-results\n', ' /api/v1/me/generated-results', '/api/v1/me/generated-results ',
            // 其他入口与空值
            '/api/v1/catalog/works/abc/view', '/api/v1/publications', '/api/v1/', '/',
            '',
        ],
    },
];

for (const { name, pattern, source, matches, rejects } of table) {
    test(`${name} 的源文本与标志位保持不变`, () => {
        assert.equal(pattern.source, source);
        assert.equal(pattern.flags, '');
        assert.equal(pattern.global || pattern.sticky, false, '带 g/y 标志的正则在 test() 之间会保留 lastIndex');
    });

    test(`${name} 匹配典型路径与边界路径`, () => {
        for (const path of matches) assert.equal(pattern.test(path), true, `应匹配 ${JSON.stringify(path)}`);
    });

    test(`${name} 拒绝相似路径、双斜杠、编码结构字符和附加内容`, () => {
        for (const path of rejects) assert.equal(pattern.test(path), false, `不应匹配 ${JSON.stringify(path)}`);
    });

    test(`${name} 重复调用结果稳定`, () => {
        for (let round = 0; round < 3; round += 1) {
            for (const path of matches) assert.equal(pattern.test(path), true);
            for (const path of rejects) assert.equal(pattern.test(path), false);
        }
    });
}

test('三个正则互不重叠', () => {
    const all = table.flatMap(entry => entry.matches);
    for (const path of all) assert.equal(table.filter(entry => entry.pattern.test(path)).length, 1, path);
});
