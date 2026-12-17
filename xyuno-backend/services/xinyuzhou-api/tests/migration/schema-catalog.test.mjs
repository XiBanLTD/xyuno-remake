import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {getTableConfig,PgDialect,isPgSequence} from 'drizzle-orm/pg-core';
import {migratedTable} from '../../scripts/migrated-table.mjs';
import {productLikesTargetCover} from '../../src/data/schema/migration-indexes.js';
import {allTables} from '../../src/data/schema/tables.js';
import * as schemaObjects from '../../src/data/schema/tables.js';
const inventory=JSON.parse(readFileSync(fileURLToPath(import.meta.url).split('/services/xinyuzhou-api/')[0]+'/docs/records/orm-completion-20261117/schema-inventory.json', 'utf8'));
const dialect=new PgDialect();const sqlText=value=>dialect.sqlToQuery(value).sql;
const clean=value=>value.replaceAll('inventory.','');
const types={'timestamp with time zone':'timestamp with time zone','timestamp without time zone':'timestamp','integer':'integer','bigint':'bigint','boolean':'boolean','text':'text','text[]':'text[]','jsonb':'jsonb','date':'date','numeric':'numeric'};
test('all original PostgreSQL tables/columns/defaults/constraints/indexes have complete typed mappings',()=>{
 const actual=Object.values(allTables).map(getTableConfig);assert.equal(actual.length,inventory.tables.length);
 for(const expected of inventory.tables.map(migratedTable)){
  const table=actual.find(t=>t.name===expected.name&&(t.schema??'inventory')===expected.schema);assert.ok(table,expected.schema+'.'+expected.name);
  assert.deepEqual(table.columns.map(c=>c.name),expected.columns.map(c=>c.name),expected.name+' columns/order');
  for(const field of expected.columns){const c=table.columns.find(c=>c.name===field.name);const label=expected.name+'.'+field.name;assert.equal(c.getSQLType(),types[field.type],label+' type');assert.equal(c.notNull,field.not_null,label+' nullability');assert.equal(c.generatedIdentity?.type??'',field.identity==='a'?'always':field.identity==='d'?'byDefault':'',label+' identity');assert.equal(c.hasDefault,field.default!==null||!!field.identity,label+' default presence');assert.equal(c.default===undefined?null:clean(sqlText(c.default)),field.default===null?null:clean(field.default),label+' default')}
  const represented=[...table.primaryKeys.map(k=>k.getName()),...table.uniqueConstraints.map(k=>k.name),...table.foreignKeys.map(k=>k.getName()),...table.checks.map(k=>k.name)].sort();assert.deepEqual(represented,expected.constraints.filter(c=>c.kind!=='n').map(c=>c.name).sort(),expected.name+' constraints');
  for(const c of expected.constraints.filter(c=>c.kind==='p'||c.kind==='u')){const columns=/\(([^)]+)\)/.exec(c.definition)[1].split(',').map(s=>s.trim());const mapped=(c.kind==='p'?table.primaryKeys:table.uniqueConstraints).find(v=>v.getName()===c.name);assert.deepEqual(mapped.columns.map(v=>v.name),columns,expected.name+' constraint columns '+c.name)}
  for(const c of expected.constraints.filter(c=>c.kind==='f')){const mapped=table.foreignKeys.find(v=>v.getName()===c.name);const ref=mapped.reference();const match=/FOREIGN KEY \(([^)]+)\) REFERENCES (?:(\w+)\.)?(\w+)\(([^)]+)\)(.*)/.exec(c.definition);assert.deepEqual(ref.columns.map(v=>v.name),match[1].split(',').map(s=>s.trim()));assert.deepEqual(ref.foreignColumns.map(v=>v.name),match[4].split(',').map(s=>s.trim()));assert.equal(getTableConfig(ref.foreignTable).name,match[3]);assert.equal(getTableConfig(ref.foreignTable).schema??'inventory',match[2]??expected.schema);for(const action of ['Update','Delete']){const m=new RegExp('ON '+action.toUpperCase()+' (CASCADE|RESTRICT|SET NULL|SET DEFAULT|NO ACTION)').exec(match[5]);assert.equal(mapped['on'+action]??'no action',m?m[1].toLowerCase():'no action')}}
  for(const c of expected.constraints.filter(c=>c.kind==='c'))assert.equal(sqlText(table.checks.find(v=>v.name===c.name).value),clean(c.definition.slice(6)),expected.name+' check '+c.name);
  const constraintNames=new Set(expected.constraints.filter(c=>c.kind==='p'||c.kind==='u').map(c=>c.name));const covering=table.name===getTableConfig(productLikesTargetCover.table).name&&expected.schema==='inventory'?[productLikesTargetCover]:[];
  for(const index of covering){
   const actual=expected.indexes.find(item=>item.name===index.name);
   const keyColumns=index.columns.map(column=>column.name).join(', ');
   const includedColumns=index.include.map(column=>column.name).join(', ');
   assert.equal(actual?.definition,`CREATE INDEX ${index.name} ON inventory.${table.name} USING ${index.method} (${keyColumns}) INCLUDE (${includedColumns})`);
   const ddl=readFileSync(new URL('../../backend/migrations/0011-product-likes-target-cover.sql',import.meta.url),'utf8').trim().replace(/\s+/g,' ');
   assert.equal(ddl,`CREATE INDEX ${index.name} ON ${table.name} (${keyColumns}) INCLUDE (${includedColumns});`);
  }
  assert.deepEqual([...table.indexes.map(i=>i.config.name),...covering.map(i=>i.name)].sort(),expected.indexes.filter(i=>!constraintNames.has(i.name)).map(i=>i.name).sort(),expected.name+' indexes');
  for(const idx of table.indexes){const expectedIndex=expected.indexes.find(v=>v.name===idx.config.name);assert.equal(idx.config.unique,expectedIndex.unique);const [before,predicate]=expectedIndex.definition.split(' WHERE ');const match=/USING (\w+) \((.*)\)$/.exec(before);assert.equal(idx.config.method,match[1]);assert.equal(sqlText(idx.config.columns[0]),clean(match[2]));assert.equal(idx.config.where?sqlText(idx.config.where):undefined,predicate?clean(predicate):undefined)}
 }
});
test('int8 and numeric schemas preserve pg strings beyond JavaScript safe integer',()=>{const wallet=allTables.billingWallets;assert.equal(wallet.balance.mapFromDriverValue('9007199254740993'),'9007199254740993');assert.equal(allTables.billingExecutions.cost_microcredits.mapFromDriverValue('12.3456789'),'12.3456789')});

test('all original sequences retain start/range/increment/cache options',()=>{const sequences=Object.values(schemaObjects).filter(isPgSequence);assert.equal(sequences.length,inventory.sequences.length);for(const expected of inventory.sequences){const seq=sequences.find(s=>s.seqName===expected.name&&(s.schema??'inventory')===expected.schema);assert.ok(seq,expected.name);for(const [key,source] of Object.entries({startWith:'start_value',minValue:'min_value',maxValue:'max_value',increment:'increment_by',cycle:'cycle',cache:'cache_size'}))assert.equal(String(seq.seqOptions[key]),String(expected[source]),expected.name+'.'+key)}});
