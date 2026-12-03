import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { embedContentProvenance, readContentProvenance, verifyContentProvenance, contentSha256 } from '../../src/infrastructure/content-provenance.js';
const metadata = { Label: '1', ContentProducer: 'test-producer', ProduceID: 'test-generation-1', ReservedCode1: '', ContentPropagator: '', PropagateID: '', ReservedCode2: '' };
test('UTF8 text roundtrip and tamper detection', () => {
 const raw = Buffer.from('这是AI生成的测试文本。\n🙂\r\n');
 const artifact = embedContentProvenance(raw, 'text/plain', metadata);
 const read = readContentProvenance(artifact.payload, artifact.mimeType);
 assert.deepEqual(read.metadata, metadata);
 assert.deepEqual(read.originalPayload, raw);
 assert.equal(read.originalHash, contentSha256(raw));
 assert.notEqual(read.originalHash, read.artifactHash);
 assert.equal(verifyContentProvenance(artifact.payload, artifact.mimeType, artifact), true);
 assert.throws(() => readContentProvenance(Buffer.from(artifact.payload.toString().replace('测试文本','伪造文本')),artifact.mimeType), /hash_mismatch/);
 assert.equal(verifyContentProvenance(Buffer.from(artifact.payload.toString().replace('test-producer','other-producer')),artifact.mimeType,artifact),false);
});
test('real PNG AIGC iTXt roundtrip preserves pixels and exact original bytes', async () => {
 const raw = await sharp({create:{width:16,height:16,channels:3,background:'#39a578'}}).png().toBuffer();
 const artifact=embedContentProvenance(raw,'image/png',metadata);
 assert.deepEqual(readContentProvenance(artifact.payload,artifact.mimeType).originalPayload,raw);
 assert.deepEqual(readContentProvenance(artifact.payload,artifact.mimeType).metadata,metadata);
 assert.deepEqual(await sharp(artifact.payload).raw().toBuffer(),await sharp(raw).raw().toBuffer());
 assert.equal(verifyContentProvenance(artifact.payload,artifact.mimeType,artifact),true);
 assert.deepEqual(embedContentProvenance(artifact.payload,artifact.mimeType,metadata).payload,artifact.payload);
 const changed=Buffer.from(artifact.payload); changed[40]^=1;
 assert.throws(()=>readContentProvenance(changed,'image/png'),/invalid_png_crc/);
 assert.equal(readContentProvenance(raw,'image/png').metadata,null);
});
test('unsupported file formats fail explicitly',()=>{
 assert.throws(()=>embedContentProvenance(Buffer.from('x'),'video/mp4',metadata),/unsupported/);
 assert.throws(()=>readContentProvenance(Buffer.from('{"format":"other"}'),'application/json'),/unsupported/);
});
test('seven fields enforce pure AI label, meaningful producer and ID, and declared content hash',()=>{
 const raw=Buffer.from('原文字节\r\n🙂');
 for(const change of [{Label:'0'},{ContentProducer:' '},{ProduceID:''},{ContentProducer:'bad\nsubject'}])
  assert.throws(()=>embedContentProvenance(raw,'text/plain',{...metadata,...change}),/invalid_content_provenance_metadata/);
 assert.throws(()=>embedContentProvenance(raw,'text/plain',{...metadata,ReservedCode1:'0'.repeat(64)}),/reserved_hash_mismatch/);
 assert.doesNotThrow(()=>embedContentProvenance(raw,'text/plain',{...metadata,ReservedCode1:contentSha256(raw)}));
 const missing={...metadata} as Record<string,string>;delete missing.PropagateID;
 assert.throws(()=>embedContentProvenance(raw,'text/plain',missing as typeof metadata),/invalid_content_provenance_metadata/);
});

test('JPEG accepts actual image bytes, reads XMP AIGC, and rejects disguised or truncated data',async()=>{
 const raw=await sharp({create:{width:8,height:8,channels:3,background:'#fff'}}).jpeg().toBuffer();
 assert.equal(readContentProvenance(raw,'image/jpeg').metadata,null);
 const json=JSON.stringify({...metadata,ReservedCode1:contentSha256(raw)}).replace(/&/g,'&amp;').replace(/"/g,'&quot;');
 const xmp=Buffer.from('http://ns.adobe.com/xap/1.0/\0'+`<rdf:Description xmlns:aigc="urn:aigc" aigc:AIGC="${json}"/>`);
 const header=Buffer.alloc(4);header.writeUInt16BE(0xffe1);header.writeUInt16BE(xmp.length+2,2);
 const artifact=Buffer.concat([raw.subarray(0,2),header,xmp,raw.subarray(2)]);
 const read=readContentProvenance(artifact,'image/jpeg');assert.equal(read.metadata?.ProduceID,metadata.ProduceID);assert.deepEqual(read.originalPayload,raw);
 assert.throws(()=>readContentProvenance(Buffer.from('not a jpeg'),'image/jpeg'),/invalid_jpeg/);
 assert.throws(()=>readContentProvenance(raw.subarray(0,-5),'image/jpeg'),/invalid_jpeg/);
});
test('MP3 validates MPEG frames and reads a UTF8 ID3 AIGC frame without inventing metadata',()=>{
 // MPEG1 layer III, 128 kbps, 44.1 kHz: one complete 417-byte frame.
 const raw=Buffer.alloc(417);Buffer.from([0xff,0xfb,0x90,0]).copy(raw);
 assert.equal(readContentProvenance(raw,'audio/mpeg').metadata,null);
 const padding=Buffer.alloc(10),body=Buffer.from('\x03AIGC\0'+JSON.stringify({...metadata,ReservedCode1:''}));
 const frame=Buffer.alloc(10);frame.write('TXXX');frame.writeUInt32BE(body.length,4);
 const tagBody=Buffer.concat([frame,body,padding]),tag=Buffer.alloc(10);tag.write('ID3');tag[3]=3;tag[6]=(tagBody.length>>>21)&127;tag[7]=(tagBody.length>>>14)&127;tag[8]=(tagBody.length>>>7)&127;tag[9]=tagBody.length&127;
 const artifact=Buffer.concat([tag,tagBody,raw]),read=readContentProvenance(artifact,'audio/mpeg');
 assert.equal(read.metadata?.ProduceID,metadata.ProduceID);assert.notEqual(read.originalHash,read.artifactHash);
 assert.throws(()=>readContentProvenance(Buffer.from('not an mp3'),'audio/mpeg'),/invalid_mp3/);
 assert.throws(()=>readContentProvenance(raw.subarray(0,-1),'audio/mpeg'),/invalid_mp3/);
});
