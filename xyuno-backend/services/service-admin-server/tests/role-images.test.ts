import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { SharpRoleImageNormalizer } from '../src/infrastructure/role-image-normalizer.js';
import { PgRoleImageRepository } from '../src/data/role-image-repository.js';
import { RoleImagesService } from '../src/business/role-images.js';
test('role image normalizer preserves original Pillow 12.1.1 WebP bytes and content identities', { timeout: 60000 }, async () => {
    const normalizer = new SharpRoleImageNormalizer();
    for (const [width, height] of [[20, 10], [1030, 700], [3000, 2000], [8000, 1000]]) {
        const raw = Buffer.alloc(width! * height! * 4);
        for (let i = 0; i < raw.length; i++) raw[i] = (i * 13 + Math.floor(i / width!) * 7) % 256;
        const input = await sharp(raw, { raw: { width: width!, height: height!, channels: 4 } }).png().toBuffer();
        const result = await normalizer.normalize(input.toString('base64'));
        const expected = execFileSync(process.env.XYUNO_IMAGE_PYTHON ?? '/private/tmp/xyuno-voice-media/python-env/bin/python', ['-B', '-c', `import sys
sys.path.insert(0,sys.argv[1])
from PIL import Image
assert Image.__version__ == '12.1.1'
from webui.role_images import normalize_image
sys.stdout.buffer.write(normalize_image(sys.stdin.read())[0])`, process.env.XYUNO_LEGACY_APPS ?? '/Users/markqin/xb-project/xyuno/apps'], { input: input.toString('base64'), maxBuffer: 5 * 1024 * 1024 });
        assert.deepEqual(Buffer.from(result.bytes), expected, `${width}x${height} encoded identity`);
    }
    for (const invalid of ['', '!!!!', 'abcd', 'YQ==\n']) await assert.rejects(normalizer.normalize(invalid), { kind: 'unprocessable' });
    await assert.rejects(normalizer.normalize('x'.repeat(3 * 1024 * 1024)), { kind: 'too_large' });
    const modes = JSON.parse(execFileSync(process.env.XYUNO_IMAGE_PYTHON ?? '/private/tmp/xyuno-voice-media/python-env/bin/python', ['-B', '-c', `import sys,io,json,base64
sys.path.insert(0,sys.argv[1])
from PIL import Image
from webui.role_images import normalize_image
rows=[]
for mode,fmt in [('I;16','PNG'),('CMYK','JPEG'),('L','PNG'),('P','PNG')]:
 im=Image.new(mode,(20,10)); im.putdata([i*137%65536 if mode=='I;16' else (i%256,2*i%256,3*i%256,4*i%256) if mode=='CMYK' else i%256 for i in range(200)])
 output=io.BytesIO(); im.save(output,format=fmt); encoded=base64.b64encode(output.getvalue()).decode()
 rows.append({'mode':mode,'input':encoded,'expected':base64.b64decode(base64.b64encode(normalize_image(encoded)[0])).hex()})
print(json.dumps(rows))`, process.env.XYUNO_LEGACY_APPS ?? '/Users/markqin/xb-project/xyuno/apps'], { encoding: 'utf8' })) as { mode: string; input: string; expected: string }[];
    for (const row of modes) assert.equal(Buffer.from((await normalizer.normalize(row.input)).bytes).toString('hex'), row.expected, row.mode);
});
test('role images preserve pending PUT failures, replay, owner scopes and the 200-image transaction limit', async t => {
    const temporary = temporaryPostgres(), pool = new pg.Pool(temporary.config);
    t.after(async () => { await pool.end(); temporary.close(); });
    await pool.query('CREATE SCHEMA platform; CREATE TABLE platform.role_images(id text primary key,device_id text,object_key text,status text,size bigint,width bigint,height bigint,created_at bigint)');
    const input = (await sharp({ create: { width: 2, height: 2, channels: 4, background: 'red' } }).png().toBuffer()).toString('base64');
    let puts = 0, fail = true;
    const service = new RoleImagesService(new PgRoleImageRepository(pool), async key => ({ user: String(key), scopes: ['history:read', 'history:write'] }), new SharpRoleImageNormalizer(), {
        put: async () => { puts++; if (fail) throw Error('PUT response lost'); }, sign: async key => 'https://fixture.invalid/' + key,
    }, () => 100);
    const upload = { api_key: 'owner', request: { action: 'upload', data: input } };
    await assert.rejects(service.handle(upload), { kind: 'upstream' });
    assert.equal((await pool.query('SELECT status FROM platform.role_images')).rows[0].status, 'pending');
    fail = false; const result = await service.handle(upload) as { image_id: string };
    assert.equal((await pool.query('SELECT status FROM platform.role_images')).rows[0].status, 'ready');
    assert.deepEqual(await service.handle(upload), result); assert.equal(puts, 2);
    assert.deepEqual(await service.handle({ api_key: 'other', request: { action: 'resolve', ids: [result.image_id] } }), { images: {} });
    const resolved = await service.handle({ api_key: 'owner', request: { action: 'resolve', ids: [result.image_id] } }) as { images: Record<string, { expires_at: number }> };
    assert.equal(resolved.images[result.image_id]!.expires_at, 3700);
    await pool.query("INSERT INTO platform.role_images SELECT lpad(n::text,64,'0'),'full','key','pending',1,1,1,0 FROM generate_series(1,200)n");
    await assert.rejects(service.handle({ ...upload, api_key: 'full' }), { kind: 'too_large' });
    assert.equal(puts, 2);
});
