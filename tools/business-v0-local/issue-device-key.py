"""Issue a real device SK as isolated test setup, without cloud provisioning.

Uses the original Tenancy business methods directly. This deliberately does
not call Console's create_application wrapper, which would schedule cloud sync.
Stdout is private protocol data consumed by verify-auth.mjs, never logged.
"""
import os
import json
from pathlib import Path
import sys
root = Path(__file__).resolve().parents[2]
legacy = Path(json.loads((root / '.runtime/business-v0-local/baseline-metadata.json').read_text())['legacySource']).parents[2]
if not (legacy / 'baseline-manifest.json').exists():
    raise RuntimeError('Run node tools/business-v0-local/prepare-baseline.mjs first')
sys.path.insert(0, str(legacy))
from webui.tenancy import Tenancy
from webui.access import ROOT
access = Tenancy(root / '.runtime/business-v0-local/python-control-plane/audit.sqlite3')
application = access.mutate(ROOT, {'action': 'create_application', 'dealer_id': 'root', 'name': '[本地认证验证] SK隔离', 'config': {}})
device = access.mutate(ROOT, {'action': 'create_device', 'app_id': application['app_id'], 'name': '[本地认证验证] 设备SK'})
import json
print(json.dumps({'issued_sk': device['issued_sk']}))
