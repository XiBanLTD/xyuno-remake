import type {IncomingMessage,ServerResponse} from 'node:http';
export function localAssetStorage(options:{directory:string;origin:string;secret:string}):{
 put(key:string,bytes:Buffer):Promise<void>;
 read(key:string):Promise<Buffer>;
 delete(key:string):Promise<void>;
 sign(key:string):Promise<string>;
 serve(request:IncomingMessage,response:ServerResponse):Promise<boolean>;
};
