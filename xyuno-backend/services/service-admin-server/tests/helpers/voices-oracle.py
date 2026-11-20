"""Original voice business methods, isolated SQLite and controlled provider replies."""
import hashlib
import json
import os
import sys
import tempfile
import threading
from pathlib import Path
root = Path(os.environ['XYUNO_LEGACY_ROOT'])
sys.path[:0] = [str(root/'apps'), str(root)]
from webui.tenancy import Tenancy
from webui.voices import Voices
from webui.access import AccessError
class Manager:
    def create_voice(self, url, model):
        return {'data': 'cosyvoice-v2-'+hashlib.sha256(url.encode()).hexdigest()[:12], 'request_id': 'fixture-create'}
    def delete_voice(self, code):
        return {'data': True, 'request_id': 'fixture-delete'}
def clean(value):
    if isinstance(value, dict): return {k:clean(v) for k,v in value.items() if k != 'created_at'}
    if isinstance(value, list): return [clean(v) for v in value]
    return value
threading.Thread.start = lambda self: self.run()
with tempfile.TemporaryDirectory(prefix='xyuno-voices-oracle-') as directory:
    access = Tenancy(Path(directory)/'platform.sqlite3')
    with access.db() as db:
        for identity in ('dealer','other'):
            db.execute("INSERT INTO accounts(id,name,role) VALUES(?,?,'dealer')",(identity,identity))
    service = Voices(access, lambda fn,*args: fn(*args), Manager(), ['system'])
    result=[]
    for step in json.load(sys.stdin):
        try:
            method=getattr(service,step['method'])
            body=method(step['actor'],step['body']) if 'body' in step else method(step['actor'])
            outcome={'status':200,'body':clean(body)}
        except AccessError as error: outcome={'status':error.status,'message':error.message}
        with access.db() as db:
            snapshot=[clean(dict(row)) for row in db.execute('SELECT * FROM voice_registrations ORDER BY id')]
            deletions=[clean(dict(row)) for row in db.execute('SELECT * FROM voice_deletions ORDER BY id')]
        result.append({'outcome':outcome,'snapshot':snapshot,'deletions':deletions})
    print(json.dumps(result,ensure_ascii=False))
