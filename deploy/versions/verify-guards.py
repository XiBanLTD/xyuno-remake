#!/usr/bin/env python3
"""No data mutations: role privileges and immutable release reject checks."""
from pathlib import Path
import json
import subprocess
root=Path(__file__).resolve().parents[2]
results=[]
for identity in ['v0_orders','v1_client','v1_business','v1_platform']:
    password=(root/f'.runtime/docker-versions/secrets/{identity}_run').read_text().strip()
    sql="""SELECT NOT has_database_privilege(current_user,current_database(),'CREATE')
        AND NOT has_schema_privilege(current_user,'public','CREATE')
        AND NOT has_schema_privilege(current_user,'release_guard','CREATE')
        AND NOT has_table_privilege(current_user,'release_guard.identity','UPDATE')"""
    result=subprocess.run(['docker','compose','-f',str(root/'deploy/versions/compose.postgres.yaml'),'exec','-T','-e',f'PGPASSWORD={password}','postgres','psql','-h','127.0.0.1','-U',f'xyuno_{identity}_run','-d',f'xyuno_{identity}','-v','ON_ERROR_STOP=1','-Atc',sql],capture_output=True,text=True)
    assert result.returncode==0 and result.stdout.strip()=='t', identity+' runtime DDL/identity protection'
    # The table exists only after its own separate migration step.
    journal='business_archive.migrations' if identity in ['v0_orders','v1_business'] else 'webapp2.__xyuno_migrations' if identity=='v1_client' else 'platform.admin_auth_migrations'
    query=f"SELECT NOT has_table_privilege(current_user,'{journal}','INSERT') AND NOT has_table_privilege(current_user,'{journal}','UPDATE') AND NOT has_table_privilege(current_user,'{journal}','DELETE')"
    args=['docker','compose','-f',str(root/'deploy/versions/compose.postgres.yaml'),'exec','-T','-e',f'PGPASSWORD={password}','postgres','psql','-h','127.0.0.1','-U',f'xyuno_{identity}_run','-d',f'xyuno_{identity}','-v','ON_ERROR_STOP=1','-Atc',query]
    result=subprocess.run(args,capture_output=True,text=True)
    assert result.returncode==0 and result.stdout.strip()=='t', identity+' journal write protection'
    name=identity+' runtime cannot create schema or rewrite identity/migration journal'
    print('PASS '+name);results.append({'name':name,'passed':True})
for image,env in [
 ('xyuno-v0-orders:local',{'RELEASE_VERSION':'v1','RELEASE_ROLE':'business'}),
 ('xyuno-v1-client:local',{'RELEASE_VERSION':'v0','RELEASE_ROLE':'orders'}),
 ('xyuno-v1-platform:local',{'RELEASE_VERSION':'v1','RELEASE_ROLE':'client'}),
]:
    args=['docker','run','--rm','--platform','linux/amd64']
    for k,v in env.items():args+=['-e',f'{k}={v}']
    result=subprocess.run(args+[image],capture_output=True,text=True)
    assert result.returncode!=0 and 'Runtime version/role differs from fixed image release' in result.stderr, image+' wrong release guard'
    name=image+' refuses changed release/role before any DB connection'
    print('PASS '+name);results.append({'name':name,'passed':True})
(root/'.runtime/docker-versions/guard-verification.json').write_text(json.dumps({'results':results},indent=2)+'\n')
