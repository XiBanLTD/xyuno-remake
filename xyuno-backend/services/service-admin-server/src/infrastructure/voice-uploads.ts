import OSS from 'ali-oss';
import type { VoiceUploads } from '../ports/voices.js';
export interface VoiceOssClient {put(key:string,data:Buffer,options:{headers:Record<string,string>}):Promise<unknown>;signatureUrl(key:string,options:{expires:number;method:string}):string;delete(key:string):Promise<unknown>;}
export class OssVoiceUploads implements VoiceUploads {
 readonly urlTtl=3600;
 constructor(private readonly bucket:VoiceOssClient,private readonly prefix='voice-enrollment/'){if(!/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/$/.test(prefix))throw Error('OSS_PREFIX must be a dedicated non-empty directory');}
 objectKey(id:string,suffix:string){return this.prefix+id+suffix;}
 private check(key:string){if(!key.startsWith(this.prefix)||!/^[0-9a-f-]{36}\.(wav|mp3|m4a)$/.test(key.slice(this.prefix.length)))throw Error('Refusing to access an object outside the enrollment directory');}
 async putAndSign(key:string,data:Uint8Array){this.check(key);await this.bucket.put(key,Buffer.from(data),{headers:{'x-oss-object-acl':'private','Content-Type':'application/octet-stream'}});return this.bucket.signatureUrl(key,{expires:this.urlTtl,method:'GET'});}
 async delete(key:string){this.check(key);await this.bucket.delete(key);}
 static fromConfiguration(config:{accessKeyId:string;accessKeySecret:string;stsToken?:string;endpoint?:string;bucket?:string;prefix?:string}){
  if(!config.accessKeyId||!config.accessKeySecret)throw Error('Both OSS_ACCESS_KEY_ID and OSS_ACCESS_KEY_SECRET are required');
  const endpoint=config.endpoint??'https://oss-cn-beijing.aliyuncs.com';const secure=endpoint.startsWith('https://')?endpoint:'https://'+endpoint.replace(/^http:\/\//,'');
  return new OssVoiceUploads(new OSS({accessKeyId:config.accessKeyId,accessKeySecret:config.accessKeySecret,stsToken:config.stsToken,endpoint:secure,bucket:config.bucket??'xinbanapp-download',timeout:30000,secure:true}),config.prefix);
 }
}
