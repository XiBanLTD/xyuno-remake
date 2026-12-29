export function scheduleLayout(view:Window,callback:()=>void):()=>void;
export interface SlowResource { host:string; elapsedMs:number; firstScreen:boolean }
export function observeOpeningProgress(root:HTMLElement,notify:(pixels:number,complete:boolean)=>void):()=>void;
export function observeFrameResources(root:HTMLElement, origins:string[], onSlow:(data:SlowResource)=>void, settled?:()=>void):
  {ready:Promise<unknown>; dispose:()=>void};
export function messagePalette(root: HTMLElement): string[][];
