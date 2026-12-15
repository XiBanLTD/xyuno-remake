#!/usr/bin/env python3
"""Read-only, source-anonymized moderation snapshot. No content or secrets exported."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone


SQL = r"""
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '60s';
SET LOCAL lock_timeout = '5s';
SET LOCAL idle_in_transaction_session_timeout = '90s';
SET LOCAL timezone = 'UTC';
SELECT CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns
 WHERE table_schema='webapp2' AND table_name='product_reports' AND column_name='target_review_id')
 THEN 'r.target_review_id' ELSE 'NULL::text' END AS review_ref \gset
WITH salt AS MATERIALIZED (SELECT md5(random()::text || clock_timestamp()::text || random()::text) AS s),
reviews AS MATERIALIZED (
 SELECT id,account_id,work_id,publication_id,status,requested_visibility,created_at,decided_at
 FROM webapp2.product_reviews),
reports AS MATERIALIZED (
 SELECT r.id,r.account_id,r.target_type,r.target_id,r.target_account_id,r.status,r.created_at,
 :review_ref AS target_review_id FROM webapp2.product_reports r),
works AS MATERIALIZED (
 SELECT p.id,p.account_id,p.source_work_id,p.visibility,p.moderation_status,p.created_at,p.updated_at
 FROM webapp2.shared_works p WHERE EXISTS(SELECT 1 FROM reviews r WHERE r.publication_id=p.id)
 OR EXISTS(SELECT 1 FROM reports r WHERE r.target_type='publication' AND r.target_id=p.id)),
records AS (
 SELECT 'reviews' AS section,jsonb_build_object(
 'id',md5(s||'review:'||id),'account_id',md5(s||'account:'||account_id),
 'work_id',md5(s||'work:'||work_id),'publication_id',md5(s||'publication:'||publication_id),
 'status',CASE WHEN status IN ('pending','approved','rejected','cancelled') THEN status ELSE 'other' END,
 'requested_visibility',CASE WHEN requested_visibility IN ('public','private','unlisted') THEN requested_visibility ELSE 'other' END,
 'created_at',created_at,'decided_at',decided_at) AS record FROM reviews CROSS JOIN salt
 UNION ALL SELECT 'reports',jsonb_build_object(
 'id',md5(s||'report:'||id),'account_id',md5(s||'account:'||account_id),
 'target_type',CASE WHEN target_type IN ('account','publication','review','post','comment') THEN target_type ELSE 'other' END,
 'target_id',md5(s||CASE WHEN target_type IN ('account','publication','review','post','comment') THEN target_type ELSE 'other' END||':'||target_id),
 'target_account_id',md5(s||'account:'||target_account_id),
 'target_review_id',md5(s||'review:'||target_review_id),
 'status',CASE WHEN status IN ('open','resolved') THEN status ELSE 'other' END,
 'created_at',created_at) FROM reports CROSS JOIN salt
 UNION ALL SELECT 'shared_works',jsonb_build_object(
 'id',md5(s||'publication:'||id),'account_id',md5(s||'account:'||account_id),
 'source_work_id',md5(s||'work:'||source_work_id),
 'visibility',CASE WHEN visibility IN ('public','private','unlisted') THEN visibility ELSE 'other' END,
 'moderation_status',CASE WHEN moderation_status IN ('pending','approved','rejected','taken_down') THEN moderation_status ELSE 'other' END,
 'created_at',created_at,'updated_at',updated_at) FROM works CROSS JOIN salt
)
SELECT jsonb_build_object('format_version',1,'captured_at',transaction_timestamp(),
 'reviews',COALESCE((SELECT jsonb_agg(record ORDER BY record->>'id') FROM records WHERE section='reviews'),'[]'::jsonb),
 'reports',COALESCE((SELECT jsonb_agg(record ORDER BY record->>'id') FROM records WHERE section='reports'),'[]'::jsonb),
 'shared_works',COALESCE((SELECT jsonb_agg(record ORDER BY record->>'id') FROM records WHERE section='shared_works'),'[]'::jsonb));
ROLLBACK;
"""

FIELDS = {
    'reviews': {'id','account_id','work_id','publication_id','status','requested_visibility','created_at','decided_at'},
    'reports': {'id','account_id','target_type','target_id','target_account_id','target_review_id','status','created_at'},
    'shared_works': {'id','account_id','source_work_id','visibility','moderation_status','created_at','updated_at'},
}


def validate(data):
    if set(data) != {'format_version','captured_at',*FIELDS} or data['format_version'] != 1:
        raise ValueError('Unexpected snapshot envelope')
    datetime.fromisoformat(data['captured_at'])
    for table, fields in FIELDS.items():
        if not isinstance(data[table], list):
            raise ValueError('Unexpected collection')
        ids = set()
        for row in data[table]:
            if set(row) != fields:
                raise ValueError('Unexpected exported fields')
            for key, value in row.items():
                if key == 'id' or key.endswith('_id'):
                    if value is not None and not re.fullmatch('[0-9a-f]{32}', value):
                        raise ValueError('Non-anonymized identifier')
                elif key.endswith('_at'):
                    if value is not None:
                        datetime.fromisoformat(value)
                elif not isinstance(value, str) or value not in {
                    'pending','approved','rejected','cancelled','other','public','private','unlisted',
                    'open','resolved','taken_down','account','publication','review','post','comment'}:
                    raise ValueError('Unexpected status value')
            if row['id'] in ids:
                raise ValueError('Duplicate identifier')
            ids.add(row['id'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--local-history', action='store_true', help='127.0.0.1 / markqin / xyuno_server_20261117; no SSH')
    parser.add_argument('--host', default='10.1.20.95')
    parser.add_argument('--ssh-user', default='serial')
    parser.add_argument('--port', type=int, default=2222)
    parser.add_argument('--database')
    parser.add_argument('--db-user')
    parser.add_argument('--container', help='Run psql via docker exec -i on the SSH host')
    parser.add_argument('--sudo-postgres', action='store_true', help='Explicit sudo -n -u postgres psql; incompatible with container/local')
    args = parser.parse_args()
    if args.sudo_postgres and (args.container or args.local_history):
        parser.error('--sudo-postgres requires direct remote psql')
    if args.local_history and args.container:
        parser.error('--container requires SSH mode')
    db = args.database or ('xyuno_server_20261117' if args.local_history else 'lingxin')
    psql = ['psql','-X','-w','-qAt','-v','ON_ERROR_STOP=1','--dbname',db]
    if args.db_user or args.local_history:
        psql += ['--username',args.db_user or 'markqin']
    if args.local_history:
        command = psql + ['--host','127.0.0.1']
    else:
        remote = (['docker','exec','-i',args.container] if args.container else
                  ['sudo','-n','-u','postgres'] if args.sudo_postgres else []) + psql
        command = ['ssh','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','-p',str(args.port),
                   '--',args.ssh_user+'@'+args.host,shlex.join(remote)]
    os.umask(0o077)
    base = Path(__file__).resolve().parents[2] / '.runtime' / 'moderation-pulls'
    if base.is_symlink():
        raise ValueError('Output directory must not be a symlink')
    base.mkdir(mode=0o700, parents=True, exist_ok=True)
    base.chmod(0o700)
    staging = Path(tempfile.mkdtemp(prefix='.partial-', dir=base))
    try:
        raw = staging / 'snapshot.json'
        # stdout goes only to a private file; stderr/SSH authentication remain interactive.
        with raw.open('wb') as output:
            subprocess.run(command,input=SQL.encode(),stdout=output,check=True,timeout=180)
        data = json.loads(raw.read_text())
        validate(data)
        counts = {table: len(data[table]) for table in FIELDS}
        digest = hashlib.sha256(raw.read_bytes()).hexdigest()
        source = {'mode':'local-history' if args.local_history else 'ssh','database':db,
                  'host':'127.0.0.1' if args.local_history else args.host,
                  'db_user':args.db_user or ('markqin' if args.local_history else 'postgres' if args.sudo_postgres else None)}
        if not args.local_history:
            source.update(ssh_user=args.ssh_user,ssh_port=args.port,container=args.container)
        (staging/'manifest.json').write_text(json.dumps({'format_version':1,'source':source,'sha256':digest,'counts':counts},indent=2)+'\n')
        destination = base / (datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+staging.name.removeprefix('.partial-'))
        staging.rename(destination)
        print(json.dumps({'directory':str(destination),'sha256':digest,'counts':counts},ensure_ascii=False))
    finally:
        if staging.exists():
            shutil.rmtree(staging)


if __name__ == '__main__':
    try:
        main()
    except subprocess.CalledProcessError as error:
        print(f'Pull failed: command exited with code {error.returncode}.',file=sys.stderr)
        sys.exit(1)
    except subprocess.TimeoutExpired:
        print('Pull failed: command exceeded the 180 second timeout.',file=sys.stderr)
        sys.exit(1)
