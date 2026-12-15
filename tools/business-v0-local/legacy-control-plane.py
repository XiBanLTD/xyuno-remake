"""Run unchanged legacy Console/Handler authentication against isolated local state.

Only bootstrap/access routes are exposed. All outbound sockets are denied; keys
are fresh synthetic constructor inputs, never loaded from the legacy runtime.
"""
import fcntl
import json
import os
from pathlib import Path
import secrets
import socket
import sys
from uuid import uuid4
from urllib.parse import urlsplit

os.umask(0o077)
root = Path(__file__).resolve().parents[2]
legacy = Path(json.loads((root / '.runtime/business-v0-local/baseline-metadata.json').read_text())['legacySource']).parents[2]
if not (legacy / 'baseline-manifest.json').exists():
    raise RuntimeError('Run node tools/business-v0-local/prepare-baseline.mjs first')
runtime = root / '.runtime/business-v0-local'
state = runtime / 'python-control-plane'
state.mkdir(parents=True, exist_ok=True, mode=0o700)
lock = (state / 'instance.lock').open('a')
fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
# Keep every legacy module/config lookup rooted in the old source tree, while
# every mutable path is passed explicitly into this isolated remake runtime.
os.environ['LINGXIN_ROOT'] = str(legacy)
sys.path[:0] = [str(legacy), str(legacy / 'tools'), str(legacy / 'libs')]
from webui.server import Console, Handler, ThreadingHTTPServer

def deny_outbound(event, args):
    if event == 'socket.connect':
        raise RuntimeError('Outbound networking is disabled for isolated legacy control plane')
sys.addaudithook(deny_outbound)
keys, credentials = state / 'keys', state / 'credentials'
if not keys.exists():
    keys.write_text('License Key 绑定SN序列号\n' + str(uuid4()) + ' ali_sn_local_only\n'
                    'App Code\napp_t_local_only\nSKU_CODE\nlocal_only\nappid\nlocal_only\n')
if not credentials.exists():
    credentials.write_text('App ID\nlocal_only\nEnterprise App Key\n' + secrets.token_hex(32) + '\n')
class LocalConsole(Console):
    def mutate_access(self, actor, body):
        if not isinstance(body, dict) or body.get('action') not in ('create_dealer', 'rotate_login', 'disable_dealer'):
            from webui.server import Problem
            raise Problem(405, '本地联调仅开放管理口令签发、轮换和账号启停。')
        return super().mutate_access(actor, body)

console = LocalConsole(keys, credentials, (runtime / 'admin.token').read_text().strip(), state)

class LocalHandler(Handler):
    def do_GET(self):
        if urlsplit(self.path).path not in ('/api/bootstrap', '/api/access'):
            return self.send(404, {'error': {'code': 'local_route_unavailable'}})
        return super().do_GET()

    def do_POST(self):
        if self.path != '/api/access':
            return self.send(405, {'error': {'code': 'local_write_unavailable'}})
        # Real Handler performs authentication, Origin, type and size checks;
        # real Console/ Tenancy process allowed local lifecycle operations.
        return super().do_POST()

# No real upstream can be reached even if an unsupported access operation is
# requested: outbound socket protection fails closed, without fake responses.
server = ThreadingHTTPServer(('127.0.0.1', 19190), LocalHandler)
server.console = console
(state / 'server.pid').write_text(str(os.getpid()) + '\n')
print(json.dumps({'controlPlane': 'legacy-python', 'source': str(legacy / 'apps/webui/server.py'),
                  'origin': 'http://127.0.0.1:19190', 'state': str(state)}), flush=True)
server.serve_forever()
