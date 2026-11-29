#!/usr/bin/env python3
"""Read-only connection matrix. Never prints credentials or connection strings."""
from pathlib import Path
import subprocess
secrets = Path(__file__).resolve().parents[2] / '.runtime/docker-versions/secrets'
identities = ['v0_orders', 'v1_client', 'v1_business', 'v1_platform']
for identity in identities:
    for kind in ['run', 'migrate']:
        name = f'{identity}_{kind}'
        password = (secrets / name).read_text().strip()
        for target in identities:
            result = subprocess.run(['docker', 'compose', '-f', str(Path(__file__).with_name('compose.postgres.yaml')), 'exec', '-T', '-e', f'PGPASSWORD={password}', 'postgres', 'psql', '-h', '127.0.0.1', '-U', f'xyuno_{name}', '-d', f'xyuno_{target}', '-v', 'ON_ERROR_STOP=1', '-Atc', 'SELECT identity FROM release_guard.identity'], capture_output=True, text=True)
            if identity == target:
                if result.returncode or result.stdout.strip() != target:
                    raise SystemExit(f'FAIL own connection {name} -> {target}')
            elif result.returncode == 0 or 'permission denied for database' not in result.stderr:
                raise SystemExit(f'FAIL cross database refusal {name} -> {target}')
        print(f'{name}: own database allowed; all 3 other databases denied')
print('32 connection checks passed')
