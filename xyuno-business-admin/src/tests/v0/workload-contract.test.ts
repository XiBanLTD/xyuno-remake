import { expect, test } from 'vitest';
import { parsePerson } from '@/live/domains/workload/model';
const daily=[{day:'2026-11-29',handled:2,decided:1,active_seconds:300,holding_end:1},{day:'2026-11-30',handled:3,decided:2,active_seconds:600,holding_end:2}];
test('both v0 and v1 shared-engine detail contract derives missing summary fields from its real daily rows',()=>{
 const person=parsePerson({admin_id:'operator',daily,holding:2});
 expect(person).toMatchObject({handled:5,decided:3,active_seconds:900,holding:2});
 expect(person.daily).toEqual(daily);
});
test('list or detail projections with explicit totals keep their authoritative values including zero',()=>{
 expect(parsePerson({admin_id:'operator',daily,handled:0,decided:8,active_seconds:1200})).toMatchObject({handled:0,decided:8,active_seconds:1200});
});
