type Row = Record<string,any>;
export const MEMORY_VERSION:number;
export function digest(bytes:string):Promise<string>;
export function needsRebind(head:Row):boolean;
export function readMemorySources(head:Row,load:(hash:string)=>Promise<Row>):Promise<{visited:Map<string,Row>}>;
