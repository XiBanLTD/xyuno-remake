/** Read native JPEG XMP and MP3 ID3 AIGC declarations. No signature or visible-label verification. */
function declaration(text: string): unknown {
 const decode = (value:string) => value.replace(/&(?:quot|apos|lt|gt|amp);/g, entity => ({'&quot;':'"','&apos;':"'",'&lt;':'<','&gt;':'>','&amp;':'&'}[entity]!));
 const attribute = /\b(?:[\w.-]+:)?AIGC\s*=\s*(["'])([\s\S]*?)\1/.exec(text);
 const element = /<(?:[\w.-]+:)?AIGC(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?AIGC\s*>/.exec(text);
 const value = attribute?.[2] ?? element?.[1];
 return value === undefined ? null : JSON.parse(decode(value.trim()));
}
export function readJpegProvenance(payload:Buffer) {
 if(payload.length<4||payload.readUInt16BE(0)!==0xffd8)throw Error('invalid_jpeg_signature');
 const retained=[payload.subarray(0,2)],labels:unknown[]=[];
 let offset=2,frame=false,scan=false;
 while(offset<payload.length){
  const start=offset;
  if(payload[offset++]!==0xff)throw Error('invalid_jpeg_marker');
  while(payload[offset]===0xff)offset++;
  const marker=payload[offset++];
  if(marker===undefined||marker===0||marker===0xd8||marker===0xd9)throw Error('invalid_jpeg_structure');
  if(offset+2>payload.length)throw Error('invalid_jpeg_segment');
  const size=payload.readUInt16BE(offset),end=offset+size;
  if(size<2||end>payload.length)throw Error('invalid_jpeg_segment');
  const data=payload.subarray(offset+2,end);
  if([0xc0,0xc1,0xc2].includes(marker)){if(data.length<6||!data.readUInt16BE(1)||!data.readUInt16BE(3))throw Error('invalid_jpeg_frame');frame=true;}
  let label:unknown=null;
  if(marker===0xe1&&data.subarray(0,29).equals(Buffer.from('http://ns.adobe.com/xap/1.0/\0')))label=declaration(data.subarray(29).toString('utf8'));
  if(label!==null)labels.push(label);else retained.push(payload.subarray(start,end));
  offset=end;
  if(marker===0xda){
   if(!frame||data.length<4||payload.readUInt16BE(payload.length-2)!==0xffd9||end>=payload.length-2)throw Error('invalid_jpeg_scan');
   retained.push(payload.subarray(end));scan=true;break;
  }
 }
 if(!scan||labels.length>1)throw Error(labels.length>1?'ambiguous_content_provenance':'invalid_jpeg_structure');
 return {metadata:labels[0]??null,originalPayload:Buffer.concat(retained)};
}
function syncsafe(bytes:Buffer):number {
 if(bytes.length!==4||bytes.some(byte=>byte>127))throw Error('invalid_id3_size');
 return bytes.reduce((value,byte)=>(value<<7)|byte,0);
}
function syncsafeBytes(size:number):Buffer {return Buffer.from([(size>>>21)&127,(size>>>14)&127,(size>>>7)&127,size&127]);}
export function readMp3Provenance(payload:Buffer) {
 let audioStart=0,original=payload,labels:unknown[]=[];
 if(payload.subarray(0,3).toString()==='ID3'){
  const version=payload[3];
  if(payload.length<10||![3,4].includes(version!)||payload[4]!==0)throw Error('unsupported_id3_version');
  const flags=payload[5]!,size=syncsafe(payload.subarray(6,10));audioStart=10+size;
  if(audioStart>payload.length||(flags&0xdf)!==0)throw Error('unsupported_id3_flags');
  const retained:Buffer[]=[];let offset=10;
  while(offset<audioStart){
   if(payload[offset]===0){if(payload.subarray(offset,audioStart).some(byte=>byte!==0))throw Error('invalid_id3_padding');retained.push(payload.subarray(offset,audioStart));break;}
   if(offset+10>audioStart)throw Error('invalid_id3_frame');
   const id=payload.toString('ascii',offset,offset+4);if(!/^[A-Z0-9]{4}$/.test(id))throw Error('invalid_id3_frame');
   const length=version===4?syncsafe(payload.subarray(offset+4,offset+8)):payload.readUInt32BE(offset+4),end=offset+10+length;
   if(end>audioStart)throw Error('invalid_id3_frame');
   const data=payload.subarray(offset+10,end);let label:unknown=null;
   if(id==='TXXX'){
    if(payload.readUInt16BE(offset+8)!==0)throw Error('unsupported_id3_text_flags');
    // AIGC TXXX uses a Latin-1 or UTF-8 description followed by JSON text.
    if(data[0]===0||data[0]===3){const text=data.subarray(1).toString(data[0]===0?'latin1':'utf8'),separator=text.indexOf('\0');if(separator>=0&&text.slice(0,separator)==='AIGC')label=JSON.parse(text.slice(separator+1).replace(/\0+$/,''));}
   }
   if(label!==null)labels.push(label);else retained.push(payload.subarray(offset,end));offset=end;
  }
  if(labels.length){const body=Buffer.concat(retained);original=Buffer.concat([payload.subarray(0,6),syncsafeBytes(body.length),body,payload.subarray(audioStart)]);}
 }
 // Validate the MPEG frame sequence, including an optional ID3v1 trailer.
 const end=payload.length>=128&&payload.toString('ascii',payload.length-128,payload.length-125)==='TAG'?payload.length-128:payload.length;
 let offset=audioStart,frames=0;
 while(offset<end){
  if(offset+4>end)throw Error('invalid_mp3_frame');
  const h=payload.readUInt32BE(offset),version=(h>>>19)&3,layer=(h>>>17)&3,index=(h>>>12)&15,rateIndex=(h>>>10)&3;
  if((h>>>21)!==0x7ff||version===1||layer!==1||index===0||index===15||rateIndex===3)throw Error('invalid_mp3_frame');
  const bitrate=(version===3?[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320]:[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[index]!*1000;
  const rate=[44100,48000,32000][rateIndex]!/(version===3?1:version===2?2:4);
  const length=Math.floor((version===3?144:72)*bitrate/rate)+((h>>>9)&1);
  if(offset+length>end)throw Error('invalid_mp3_frame');offset+=length;frames++;
 }
 if(!frames||labels.length>1)throw Error(labels.length>1?'ambiguous_content_provenance':'invalid_mp3_structure');
 return {metadata:labels[0]??null,originalPayload:original};
}
