"""Read-only import of the original Python implementation; isolated SQLite only."""
import json
import os
import secrets
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(os.environ['XYUNO_LEGACY_ROOT']) / 'apps'))
from webui.tenancy import Tenancy
from webui.access import AccessError

counter = 0
def token_hex(size):
    global counter
    counter += 1
    return format(counter, 'x').zfill(size * 2)

secrets.token_hex = token_hex
time.time = lambda: 1800000000
queries = {
    'accounts': 'SELECT id,name,role,parent_id,disabled FROM accounts ORDER BY id',
    'plans': 'SELECT dealer_id,expires_at,max_apps,max_devices,concurrency,request_quota,concurrency_max,concurrency_editable FROM dealer_plans ORDER BY dealer_id',
    'keys': 'SELECT id,account_id,digest,expires_at,revoked FROM access_keys ORDER BY id',
    'audit': 'SELECT actor_id,action,target FROM access_audit ORDER BY id',
}
with tempfile.TemporaryDirectory(prefix='xyuno-accounts-oracle-') as directory:
    service = Tenancy(Path(directory) / 'platform.sqlite3')
    results = []
    for step in json.load(sys.stdin):
        try:
            outcome = {'status': 200, 'body': service.mutate(step['actor'], step['body'])}
        except AccessError as error:
            outcome = {'status': error.status, 'message': error.message}
        with service.db() as db:
            snapshot = {name: [dict(row) for row in db.execute(query)] for name, query in queries.items()}
        results.append({'outcome': outcome, 'snapshot': snapshot})
    print(json.dumps(results, ensure_ascii=False))
