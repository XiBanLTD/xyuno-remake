import type { ServerResponse } from 'node:http';
import type { VoiceStream, VoiceResult } from '../../business/ports/voices.js';
export class HttpVoiceStream implements VoiceStream {
    constructor(private readonly response: ServerResponse) { }
    start() { this.response.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff' }); this.response.flushHeaders?.(); }
    closed() { return this.response.destroyed; }
    end() { this.response.end(); }
    async write(value: VoiceResult) { const res = this.response; if (res.destroyed)
        return; if (!res.write(JSON.stringify(value) + '\n')) {
        await new Promise<void>(resolve => { const done = () => { clearTimeout(timer); res.off('drain', done); res.off('close', done); resolve(); }; const timer = setTimeout(() => { res.destroy(); done(); }, 10000); res.once('drain', done); res.once('close', done); });
    } }
}
