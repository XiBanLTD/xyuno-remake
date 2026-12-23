import {auditDimensions} from '../../shared/security-audit-results.js';
import type {AuditDimension,AuditScenario} from '../../business/ports/security-audit.js';
/**
 * Layout shared by the Rollup_Builder (writes) and the summary query (reads) of the hourly pre-aggregation (design C21, migration 0045).
 * The stats document of a rollup row is {selection: Part}, selection being "all" or a dimension id; a Part holds
 *   n r lk cx cv ct iv f u c cg uc mu det   counts: total, risk, linked, card context, conversation, with content, invalid scan result,
 *                                           technical failed / unknown / confirmed, categorized / uncategorized / multi, work detections
 *   ob [min_time, min_id, max_time, max_id] observed range; the ids are the smallest at the earliest and the largest at the latest instant
 *   sv {service: [count, risk, first_time, first_id]}
 *   rk {severity: [count, first_time, first_id]}
 *   ca {category: {severity: [count, first_time, first_id]}}
 *   lb {label: [count, first_time, first_id, ord]}
 *   dm {dimension: [total, risk]}           only where the dimension counts depend on this part (see readers)
 * Times are UTC ISO text, so they do not depend on the session time zone of the writer; readers cast them back to timestamptz.
 */
export const rollupSelections:readonly AuditDimension[]=['all',...auditDimensions.map(item=>item.id)];
export const rollupSegments=['input','output','unknown','work','manual'] as const;
export type RollupSegment=(typeof rollupSegments)[number];
/** Scenario slot inside the `views` bitmask of a user row: the scenario a record was counted under. */
const scenarioSlot={input:0,output:1,unknown:2,card:3} as const;
/** Bit of the `views` bitmask of the user table: one bit per (dimension selection, scenario slot). */
export function rollupViewBit(selection:AuditDimension,slot:keyof typeof scenarioSlot){
 const index=rollupSelections.indexOf(selection);
 if(index<0)throw new Error('Unknown dimension selection: '+selection);
 return 1<<(index*4+scenarioSlot[slot]);
}
/** Bits a request with this selection and scenario reads: all = the three request stages, card = work detections. */
export function rollupViewMask(selection:AuditDimension,scenario:AuditScenario){
 const slots=scenario==='all'?(['input','output','unknown'] as const):[scenario] as const;
 return slots.reduce((mask,slot)=>mask|rollupViewBit(selection,slot),0);
}
/** SQL text of a timestamptz expression as the UTC ISO text the stats documents store. */
export const rollupTimeText=(expression:string)=>`to_char(${expression} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
/** Segments a request reads for its main statistics (not the dimension, stage and work counts, which have their own rules). */
export function rollupMainSegments(scenario:AuditScenario,dimension:AuditDimension):RollupSegment[]{
 if(scenario==='card')return dimension==='all'?['work','manual']:['work'];
 return scenario==='all'?['input','output','unknown']:[scenario];
}
