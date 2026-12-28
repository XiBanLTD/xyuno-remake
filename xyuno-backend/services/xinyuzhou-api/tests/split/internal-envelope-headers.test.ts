import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { sendEnvelope, sendEnvelopeFailure } from '../../src/api/internal-envelope.js';

// D3 用户 2026-12-28 授权修复（Q8）：内部信封的失败响应补 Cache-Control: no-store 与 X-Content-Type-Options: nosniff。
// 成功响应不变；已经设置了 Cache-Control 的响应保留自己的值。逐字节快照见 internal-envelope-snapshot.test.ts。
async function serve(run: (res: express.Response) => void) {
    const app = express();
    app.get('/x', (_req, res) => run(res));
    const server: Server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/x`);
    const body = await response.json();
    await new Promise(resolve => server.close(resolve));
    return { response, body };
}
test('failure envelopes are not cacheable and not sniffed', async () => {
    const { response, body } = await serve(res => sendEnvelopeFailure(res, 409, 'conflict', '冲突'));
    assert.equal(response.status, 409);
    assert.deepEqual(body, { code: 'conflict', data: null, message: '冲突' });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
});
test('a failure keeps the Cache-Control the route already chose', async () => {
    const { response } = await serve(res => sendEnvelopeFailure(res.set('Cache-Control', 'private, no-store'), 403, 'permission_denied', '无权'));
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
});
test('success envelopes keep their headers', async () => {
    const { response, body } = await serve(res => sendEnvelope(res, { a: 1 }));
    assert.deepEqual(body, { code: 'ok', data: { a: 1 }, message: '成功' });
    assert.equal(response.headers.get('cache-control'), null);
    assert.equal(response.headers.get('x-content-type-options'), null);
});
