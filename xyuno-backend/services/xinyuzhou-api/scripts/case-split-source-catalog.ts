import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {restoreCaseSource} from './case-split-source.ts';
import {readCatalog} from '../src/data/migrations/catalog.ts';

const source=await restoreCaseSource();
const pool=new pg.Pool(source.config);
try {
  const client=await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const objects=[];
    for(const name of ['webapp2','billing']){
      const catalog=await readCatalog(client,name);
      objects.push({schema:name,tables:catalog.tables.map(t=>({name:t.name,columns:t.columns.map(c=>c.name),
        constraints:t.constraints.map(c=>c.name),indexes:t.indexes.map(i=>i.name),triggers:t.triggers.map(g=>g.name)})),
        functions:catalog.functions.map(f=>({name:f.name,arguments:f.arguments})),sequences:catalog.sequences.map(s=>s.name)});
    }
    await client.query('COMMIT');
    const output=fileURLToPath(new URL('../../../docs/records/case-split-20261119/local-catalog.json',import.meta.url));
    writeFileSync(output,JSON.stringify(objects,null,2)+'\n');
    console.log('Restored catalog (business tables, including migration metadata):',objects.map(o=>[o.schema,o.tables.length]));
  } finally {client.release();}
} finally {await pool.end(); await source.close();}
