#!/usr/bin/env python3
"""Exercise real v1 private volume + HTTP path; never print signed URLs/keys."""
import hashlib
import hmac
import json
import subprocess
import urllib.error
import urllib.request
import uuid
from pathlib import Path
root = Path(__file__).resolve().parents[2]
compose = ['docker', 'compose', '-f', str(root/'deploy/versions/compose.v1.yaml'), 'exec', '-T', 'client', 'bun', '-e']
key = 'webapp2-assets/asset_' + str(uuid.uuid4()) + '.webp'
setup = '''import {readFileSync} from "node:fs";import {localAssetStorage} from "/app/vendor/xinyuzhou-api/backend/assets/local-storage.mjs";
const s=localAssetStorage({directory:"/data/assets",origin:"http://127.0.0.1:22801",secret:readFileSync("/run/secrets/asset_signing","utf8").trim()});
await s.put(KEY,Buffer.from("isolated-local-volume-check"));console.log(await s.sign(KEY));'''.replace('KEY', json.dumps(key))
def status(path, host, port):
    req = urllib.request.Request(f'http://127.0.0.1:{port}{path}', headers={'Host':host})
    try:
        with urllib.request.urlopen(req, timeout=10) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
try:
    supplied = subprocess.run(compose+[setup],check=True,capture_output=True,text=True).stdout.strip()
    from urllib.parse import urlsplit, parse_qs, urlencode
    parsed = urlsplit(supplied)
    code, body = status(parsed.path+'?'+parsed.query, 'v1.localhost:22801', 22801)
    assert code == 200 and body == b'isolated-local-volume-check', 'own version signed read'
    print('PASS v1 real private volume signed HTTP read')
    params = parse_qs(parsed.query)
    expires = params['expires'][0]
    # A separate local v0-style signing key cannot authorize this version.
    wrong = hmac.new(b'v0-independent-test-signing-key-0000000000',(key+'\n'+expires).encode(),hashlib.sha256).hexdigest()
    query = urlencode({'expires':expires,'signature':wrong})
    assert status(parsed.path+'?'+query,'v1.localhost:22801',22801)[0] == 403
    print('PASS independent signing key rejected by v1')
    assert status(parsed.path+'?'+parsed.query,'v0.localhost:22800',22800)[0] == 404
    print('PASS v0 entry refuses v1 signed object route')
    (root/'.runtime/docker-versions/asset-verification.json').write_text(json.dumps({'checks':['v1 real private volume signed HTTP read 200','independent signing key refused 403','v0 entry refuses v1 signed object route 404'],'passed':True},indent=2)+'\n')
finally:
    cleanup='import {unlink} from "node:fs/promises";await unlink("/data/assets/"+'+json.dumps(key.split('/')[1])+');'
    subprocess.run(compose+[cleanup],check=True,capture_output=True,text=True)
