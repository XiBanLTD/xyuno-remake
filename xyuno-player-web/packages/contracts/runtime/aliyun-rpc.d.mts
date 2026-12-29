export interface AliCredentials { AccessKeyId:string; AccessKeySecret:string; SecurityToken?:string }
export function signedRpc(host:string, action:string, version:string, fields:Record<string,string>, credentials:AliCredentials):Promise<Response>;
