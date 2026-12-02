import test from 'node:test';
import assert from 'node:assert/strict';
import {localAuditDatabase,withLocalAuditSource} from '../../src/runtime/security-audit-local.js';
test('local audit rejects nonlocal databases and preserves ordinary source',()=>{
 assert.equal(localAuditDatabase(undefined),undefined);
 for(const url of ['postgresql://localhost/production','postgresql://remote/xyuno_security_audit_local?host=/private/tmp/xyuno-admin-pg-test','postgresql://localhost/xyuno_security_audit_local?host=/var/run/postgresql'])assert.throws(()=>localAuditDatabase(url));
});
test('local exports carry dataset provenance and remain distinguishable',()=>{
 const result=withLocalAuditSource({filename:'安全审计记录.csv',csv:'\uFEFF"记录编号"\r\n"brief_123"\r\n',record_count:1});
 assert.match(String(result.filename),/脱敏演练/);
 assert.match(String(result.csv),/虚拟账号/);
 assert.match(String(result.csv),/brief_123/);
 assert.equal(result.data_source.kind,'local_rehearsal');
});
