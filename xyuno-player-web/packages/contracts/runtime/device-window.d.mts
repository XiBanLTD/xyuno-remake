type Row = Record<string,any>;
export function selectWindow(head:Row,body:Row,load:(hash:string)=>Promise<Row>):Promise<{selected:Map<string,Row>,visited:Map<string,Row>}>;
export function operation(path:string,method:string,value?:Row):Row;
