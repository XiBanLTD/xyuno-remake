import test from 'node:test';
import assert from 'node:assert/strict';
import { connect, type Socket } from 'node:net';
import { createManagementServer } from '../src/runtime/server.js';
test('Bun preserves 24 admitted TCP sockets and releases admission on disconnect', async (t) => {
    const app = createManagementServer({ postgres: { host: '/nonexistent-test-only' }, rootToken: 'fixture-root', secrets: [],
        bootstrap: { settings: {}, voices: [], clientUrl: '', promptVariable: '', configuredSnCount: 0 } });
    const sockets: Socket[] = [];
    t.after(async () => { for (const socket of sockets)
        socket.destroy(); await app.close(); });
    assert.equal(app.server.maxConnections, 24);
    assert.equal(app.server.timeout, 30000);
    await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const address = app.server.address();
    assert(address && typeof address === 'object');
    const connections = () => new Promise<number>((resolve, reject) => app.server.getConnections((error, count) => error ? reject(error) : resolve(count)));
    const eventually = async (predicate: () => Promise<boolean>) => {
        const end = Date.now() + 1500;
        while (Date.now() < end) {
            if (await predicate())
                return;
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        assert.fail('TCP admission did not reach expected state');
    };
    const open = async () => {
        const socket = connect({ host: '127.0.0.1', port: address.port });
        sockets.push(socket);
        await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
        return socket;
    };
    for (let index = 0; index < 24; index++)
        await open();
    await eventually(async () => (await connections()) === 24);
    const overflow = await open();
    await eventually(async () => overflow.destroyed);
    assert.equal(await connections(), 24);
    sockets[0]!.destroy();
    await eventually(async () => (await connections()) === 23);
    const replacement = await open();
    await eventually(async () => (await connections()) === 24);
    assert.equal(replacement.destroyed, false);
    // Trigger the same registered timeout handler without waiting 30 seconds.
    const serverSocket = await new Promise<Socket>(resolve => {
        sockets[1]!.destroy();
        void eventually(async () => (await connections()) === 23).then(() => {
            app.server.once('connection', resolve);
            void open();
        });
    });
    app.server.emit('timeout', serverSocket);
    await eventually(async () => (await connections()) === 23);
});
