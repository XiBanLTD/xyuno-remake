"""Detach the tracked legacy harness, and wait for authenticated readiness."""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import time
from urllib.request import Request, urlopen

root = Path(__file__).resolve().parents[2]
runtime = root / '.runtime/business-v0-local'
for port in (18084, 19190):
    with socket.socket() as connection:
        connection.settimeout(1)
        if connection.connect_ex(('127.0.0.1', port)) == 0:
            raise RuntimeError(f'Local port {port} is already in use; inspect the existing process before stopping it')
runtime.mkdir(parents=True, exist_ok=True, mode=0o700)
node = shutil.which('node')
if node is None:
    raise RuntimeError('Node is required')
with (runtime / 'server.log').open('a') as log:
    process = subprocess.Popen([node, str(root / 'tools/business-v0-local/start.mjs')], cwd=root,
        env={'PATH': os.environ['PATH'], 'SUPPORT_USER_HTTP': os.environ.get('SUPPORT_USER_HTTP', '')}, stdin=subprocess.DEVNULL,
        stdout=log, stderr=subprocess.STDOUT, start_new_session=True, close_fds=True)
for attempt in range(100):
    if process.poll() is not None:
        raise RuntimeError('Local v0 process exited; inspect server.log')
    try:
        with urlopen('http://127.0.0.1:18084/readyz', timeout=1) as response:
            if response.status == 200:
                request = Request('http://127.0.0.1:19190/api/bootstrap', headers={
                    'Authorization': 'Bearer ' + (runtime / 'admin.token').read_text().strip()})
                with urlopen(request, timeout=1) as auth:
                    body = json.load(auth)
                if body.get('principal', {}).get('id') == 'root' and not body.get('local_fixture'):
                    print(f'Ready: real legacy Python 19190 + legacy Node 18084, parent PID {process.pid}.')
                    break
    except OSError:
        pass  # Expected while listeners initialize; bounded startup deadline.
    time.sleep(0.1)
else:
    process.terminate()
    raise RuntimeError('Timed out waiting for local real-auth readiness; inspect server.log')
