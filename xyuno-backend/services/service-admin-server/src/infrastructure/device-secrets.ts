import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto';
import type {DeviceSecrets} from '../ports/device-secrets.js';
/** Preserves Python AESGCM: nonce(12) + ciphertext + tag(16), key_id UTF-8 AAD. */
export class AesDeviceSecrets implements DeviceSecrets {
  private readonly secret: Buffer;
  constructor(secret:Uint8Array){if(secret.byteLength!==32)throw Error('Device secret key must contain 32 bytes');this.secret=Buffer.from(secret);}
  digest(key:string){return createHash('sha256').update(key,'utf8').digest('hex');}
  encrypt(keyId:string,key:string){
    const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.secret,nonce);
    cipher.setAAD(Buffer.from(keyId,'utf8'));
    return Buffer.concat([nonce,cipher.update(key,'utf8'),cipher.final(),cipher.getAuthTag()]);
  }
  decrypt(keyId:string,ciphertext:Uint8Array,digest:string){
    const blob=Buffer.from(ciphertext);
    if(blob.length<28)throw Error('Invalid device ciphertext');
    const cipher=createDecipheriv('aes-256-gcm',this.secret,blob.subarray(0,12));
    cipher.setAAD(Buffer.from(keyId,'utf8'));cipher.setAuthTag(blob.subarray(-16));
    const bytes=Buffer.concat([cipher.update(blob.subarray(12,-16)),cipher.final()]);
    const key=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    if(this.digest(key)!==digest)throw Error('Device secret digest mismatch');
    return key;
  }
  issue(){const keyId=randomBytes(12).toString('hex'),key='sk-'+keyId+'.'+randomBytes(32).toString('hex');return {keyId,key,digest:this.digest(key),ciphertext:this.encrypt(keyId,key)};}
}
