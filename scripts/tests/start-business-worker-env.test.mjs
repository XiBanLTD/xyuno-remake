import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const supervisor = fileURLToPath(new URL('../lib/start-business.py',import.meta.url));

function childEnvironment(name, archiveEnabled) {
    const program = `
import json, runpy, sys
select = runpy.run_path(sys.argv[1])["child_environment"]
env = json.load(sys.stdin)
print(json.dumps(select(env, sys.argv[2], sys.argv[3]=="1")))
`;
    return JSON.parse(execFileSync('python3',['-B','-c',program,supervisor,name,archiveEnabled?'1':'0'],{
        input: JSON.stringify({
            WEBAPP2_DATABASE_URL:'fixture-client',
            BUSINESS_ADMIN_DATABASE_URL:'fixture-business',
            WEBAPP2_SERVICE_TOKEN_FILE:'/fixture/client.token',
            CASE_ARCHIVE_TOKEN_FILE:'/fixture/archive.token',
            CASE_ARCHIVE_BUSINESS_ORIGIN:'http://127.0.0.1:1234',
            ADMIN_SERVICE_TOKEN_FILE:'/fixture/admin.token',
            ADMIN_CLIENT_ORIGIN:'http://127.0.0.1:1235',
            CLIENT_INGEST_ENABLED:'0',
        }),
        encoding:'utf8',
    }));
}

test('the single supervised worker gets only its configured Business reporting peer',()=>{
    const worker=childEnvironment('worker',true);
    assert.deepEqual(worker,{
        WEBAPP2_DATABASE_URL:'fixture-client',
        WEBAPP2_SERVICE_TOKEN_FILE:'/fixture/client.token',
        CASE_ARCHIVE_TOKEN_FILE:'/fixture/archive.token',
        CASE_ARCHIVE_BUSINESS_ORIGIN:'http://127.0.0.1:1234',
        CLIENT_INGEST_ENABLED:'0',
    });
    const disabled=childEnvironment('worker',false);
    assert.equal(disabled.CASE_ARCHIVE_TOKEN_FILE,undefined);
    assert.equal(disabled.CASE_ARCHIVE_BUSINESS_ORIGIN,undefined);
    const frontend=childEnvironment('frontend',true);
    assert.equal(frontend.CASE_ARCHIVE_TOKEN_FILE,undefined);
    assert.equal(frontend.ADMIN_SERVICE_TOKEN_FILE,undefined);
    assert.equal(frontend.WEBAPP2_DATABASE_URL,undefined);
    const client=childEnvironment('client',true);
    assert.equal(client.CASE_ARCHIVE_TOKEN_FILE,'/fixture/archive.token');
    assert.equal(client.ADMIN_SERVICE_TOKEN_FILE,'/fixture/admin.token');
    const business=childEnvironment('business-admin',true);
    assert.equal(business.BUSINESS_ADMIN_DATABASE_URL,'fixture-business');
    assert.equal(business.WEBAPP2_DATABASE_URL,undefined);
});
