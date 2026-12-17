"""Render reviewed pg_catalog inventory as typed Drizzle query/schema definitions.
Does not execute DDL or access an application database.
"""
from pathlib import Path
import json,re,subprocess
root=Path(__file__).resolve().parents[1]
inventory_path=root.parents[1]/'docs/records/orm-completion-20261117/schema-inventory.json'
# Apply the reviewed increments to the original inventory before rendering.
inventory=json.loads(subprocess.check_output(['node','--input-type=module','-e',"""
import {readFileSync} from 'node:fs';
import {migratedTable} from './scripts/migrated-table.mjs';
const inventory=JSON.parse(readFileSync(process.argv[1],'utf8'));
console.log(JSON.stringify({...inventory,tables:inventory.tables.map(migratedTable)}));
""",str(inventory_path)],cwd=root))

json_types={
 ('generation_events','payload'):"LiveEvent['payload']",
 ('provider_executions','reservation'):"Execution['reservation']",('provider_executions','response'):'InferenceResult',
 ('product_admin_requests','result'):'AdminResult',
 ('assets','status'):"'pending' | 'ready' | 'deleting' | 'deleted'",
 ('migration_imports','report'):'ImportReport',
 ('registration_invite_actions','response'):'InvitationResponse',
 ('accounts','profile_settings'): "JobAccount['profile_settings']",
 ('conversations','work_snapshot'):'ConversationSnapshot',
 ('conversation_saves','snapshot'):'ConversationSaveSnapshot',
 ('conversation_memories','source_message_ids'):'string[]',
 ('generation_jobs','input'):'JobInput',('generation_jobs','result'):'JobResult',('generation_jobs','error'):'JobProblem',
 ('generation_steps','request'):'ModelRequest',('generation_steps','result'):'ModelResult',
 ('product_orders','snapshot'):'Catalog',('product_reviews','snapshot'):'Snapshot',
 ('product_comments','mentions'):'string[]',('product_ticket_messages','attachments'):'string[]',
}
def camel(s):return re.sub(r'_([a-z])',lambda m:m[1].upper(),s)
def name(schema,table):return ('billing'+camel(table).capitalize() if schema=='billing' else camel(table))
def js(s):return json.dumps(s,ensure_ascii=False)
def clean(s):return s.replace('inventory.','')
def raw(s):return 'sql.raw('+js(clean(s))+')'
def cols(s):return [x.strip().strip('"') for x in s.split(',')]
lines=["// Complete mapping of the existing PostgreSQL baseline, including later ALTERs.","// Generated from the reviewed catalog by scripts/generate-orm-schema.py; no DDL is executed.","// Business tables intentionally remain unqualified: the transaction owns search_path.","import { sql } from 'drizzle-orm';", "import pg from 'pg';", "import type { ConversationSnapshot, ConversationSaveSnapshot } from '../../business/ports/conversations.js';", "import type { JobAccount, JobInput, JobResult, JobProblem, ModelRequest, ModelResult } from '../../business/ports/jobs.js';", "import type { LiveEvent } from '../../business/ports/conversations-live.js';", "import type { Execution, InferenceResult } from '../../business/ports/inference.js';", "import type { AdminResult } from '../../business/ports/product-operations-admin.js';", "import type { ImportReport } from '../../business/ports/workspace.js';", "import type { InvitationResponse } from '../../business/ports/invitations.js';", "import type { Catalog } from '../../business/ports/product-commerce.js';", "import type { Snapshot } from '../../business/ports/works.js';", "import { pgTable, pgSchema, text, integer, boolean, jsonb, timestamp, numeric, doublePrecision, real, date, customType, primaryKey, unique, foreignKey, check, index, uniqueIndex, pgSequence } from 'drizzle-orm/pg-core';", "", "// node-postgres returns int8 as strings. Do not silently lose precision or change API types.", "import { int8 } from './int8.js';", "// Preserve pg DATE local-midnight parsing and its Date parameter encoding.", "const parsePgDate: (value: string) => Date = pg.types.getTypeParser(1082, 'text');", "const pgDate = customType<{ data: Date; driverData: string | Date }>({ dataType: () => 'date', fromDriver: value => value instanceof Date ? value : parsePgDate(value) });", "const billing = pgSchema('billing');", '']
for t in inventory['tables']:
 n=name(t['schema'],t['name']);fn='billing.table' if t['schema']=='billing' else 'pgTable'
 lines.append('export const '+n+' = '+fn+'('+js(t['name'])+', {')
 for c in t['columns']:
  typ=c['type'];base={'text':'text()', 'text[]':'text().array()', 'integer':'integer()', 'bigint':'int8()', 'boolean':'boolean()', 'jsonb':'jsonb()', 'timestamp with time zone':"timestamp({ withTimezone: true, mode: 'date' })",'timestamp without time zone':"timestamp({ mode: 'date' })",'numeric':'numeric()', 'double precision':'doublePrecision()', 'real':'real()', 'date':'pgDate()'}.get(typ)
  if not base:raise Exception('unsupported '+typ)
  if t['name']=='assets' and c['name']=='status':base+=".$type<'pending' | 'ready' | 'deleting' | 'deleted'>()"
  if typ=='jsonb':
   default=c['default'] or ''
   if (t['name'],c['name']) in json_types:base+='.$type<'+json_types[(t['name'],c['name'])]+'>()'
   elif default.startswith("'["):base+='.$type<unknown[]>()'
   elif default.startswith("'{") or c['name'] in ['content','settings','config','price']:base+='.$type<Record<string, unknown>>()'
   else:base+='.$type<unknown>()'
  if c['identity']:base+=('.generatedAlwaysAsIdentity()' if c['identity']=='a' else '.generatedByDefaultAsIdentity()')
  if c['not_null']:base+='.notNull()'
  if c['default'] is not None:base+='.default('+raw(c['default'])+')'
  lines.append('  '+c['name']+': '+base+',')
 lines.append('}, t => [')
 constraint_indexes=set()
 for c in t['constraints']:
  kind=c['kind'];d=c['definition'];cn=js(c['name'])
  if kind in ('p','u'):
   cs=cols(re.search(r'\(([^)]+)\)',d)[1]);refs=', '.join('t.'+s for s in cs)
   expr='primaryKey({ name: '+cn+', columns: ['+refs+'] })' if kind=='p' else 'unique('+cn+').on('+refs+')';constraint_indexes.add(c['name'])
  elif kind=='c':expr='check('+cn+', '+raw(d.removeprefix('CHECK '))+')'
  elif kind=='f':
   m=re.match(r'FOREIGN KEY \(([^)]+)\) REFERENCES (?:(\w+)\.)?(\w+)\(([^)]+)\)(.*)',d)
   if not m:raise Exception(d)
   ref=name(m[2] or t['schema'],m[3]);expr='foreignKey({ name: '+cn+', columns: ['+', '.join('t.'+s for s in cols(m[1]))+'], foreignColumns: ['+', '.join(ref+'.'+s for s in cols(m[4]))+'] })'
   for action in ['UPDATE','DELETE']:
    act=re.search('ON '+action+r' (CASCADE|RESTRICT|SET NULL|SET DEFAULT|NO ACTION)',m[5])
    if act:expr+='.'+('onUpdate' if action=='UPDATE' else 'onDelete')+'('+js(act[1].lower())+')'
  elif kind=='n':continue # PostgreSQL 18 catalog NOT NULL constraint; represented by .notNull().
  else:raise Exception('constraint '+kind)
  lines.append('  '+expr+',')
 for idx in t['indexes']:
  if idx['name'] in constraint_indexes:continue
  # PostgreSQL INCLUDE is owned by versioned SQL and tracked in migration-indexes.ts.
  if idx['name']=='product_likes_target_cover' and t['name']=='product_likes' and ' INCLUDE ' in idx['definition']:continue
  m=re.search(r'USING (\w+) \((.*)\)(?: WHERE (.*))?$',idx['definition'])
  if not m:raise Exception('index '+idx['definition'])
  # Separate WHERE before parsing expressions so greedy parentheses do not absorb the predicate.
  before,_,pred=idx['definition'].partition(' WHERE ');m=re.search(r'USING (\w+) \((.*)\)$',before)
  expr=('uniqueIndex' if idx['unique'] else 'index')+'('+js(idx['name'])+').using('+js(m[1])+', '+raw(m[2])+')'
  if pred:expr+='.where('+raw(pred)+')'
  lines.append('  '+expr+',')
 lines.extend([']);',''])
lines.append('// Sequences belong to the original SQL baseline; values remain pg strings.')
for seq in inventory['sequences']:
 n=name(seq['schema'],seq['name']);fn='billing.sequence' if seq['schema']=='billing' else 'pgSequence'
 opts={k:seq[s] for k,s in [('startWith','start_value'),('minValue','min_value'),('maxValue','max_value'),('increment','increment_by'),('cycle','cycle'),('cache','cache_size')]}
 lines.append('export const '+n+' = '+fn+'('+js(seq['name'])+', '+json.dumps(opts)+');')
lines.extend(['', 'export const allTables = {',*['  '+name(t['schema'],t['name'])+',' for t in inventory['tables']],'};',''])
(root/'src/data/schema/tables.ts').write_text('\n'.join(lines))
