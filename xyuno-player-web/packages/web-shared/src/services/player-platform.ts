import { appPath } from '../paths';

// Web keeps browser credentials, streaming and system downloads. Only an
// authenticated Android entry installs device capabilities, before mounting Vue.
export interface PlayerStorage {
  activate(account:string,api?:import('./api').GatewayApi): Promise<() => void>;
  saving(account:string): (confirmed:boolean) => void;
  database(): IDBDatabase;
  copy(key:string,value?:string|null): Promise<string|null>;
  entries(prefix:string,keysOnly:boolean): Promise<Array<{key:string;value:string}>>;
}
export interface PlayerUpdates {
  readonly name?:string;
  readonly revision?:number;
  readonly available:boolean;
  readonly checking:boolean;
  subscribe(listener:()=>void):()=>void;
  check():Promise<void>;
  leave():void;
  heartbeat(row:unknown):void;
  hold(write:Promise<unknown>):void;
}
export interface PlayerPlatform {
  updates?:PlayerUpdates;
  storage: PlayerStorage;
  request?(path: string, init?: RequestInit): Promise<Response>;
  uploadBackupPart?(url:string, fields:Record<string,string>, part:Blob, signal:AbortSignal): Promise<void>;
  publicPage: string;
  hasSession?: boolean;
  membershipQr?: boolean;
  save(file: Blob, kind: 'archive' | 'cover' | 'recovery' | 'share'): Promise<boolean>;
  share(url: string): Promise<void>;
  subscribe?(key: string, signal: AbortSignal, ready: () => void): Promise<void>;
  revoke(): void;
}
export let playerPlatform: PlayerPlatform | undefined;
export function installPlayerPlatform(platform: PlayerPlatform) {
  if (playerPlatform) throw new Error('重复初始化客户端');
  playerPlatform = platform;
}
export function playerFetch(path: string, init?: RequestInit) {
  return playerPlatform?.request ? playerPlatform.request(path, init) : fetch(path, init);
}
export function publicPlayerUrl() {
  return playerPlatform ? new URL(playerPlatform.publicPage) : new URL(appPath('/'), location.origin);
}
