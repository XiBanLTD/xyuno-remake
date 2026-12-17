import { requireValue } from "../rules.js";

// The generation staging contract accepts bounded mono PCM WAV.
const bytesLimit = 5 * 1024 * 1024;
export function stagedAudio(encoded: unknown) {
    requireValue(typeof encoded==='string' && encoded.length<=Math.ceil(bytesLimit/3)*4,
        'invalid_audio','请选择 5 MB 以内的 WAV 文件。');
    const data=Buffer.from(encoded,'base64');
    requireValue(data.length>44 && data.length<=bytesLimit && data.toString('base64')===encoded &&
        data.toString('ascii',0,4)==='RIFF' && data.readUInt32LE(4)===data.length-8 &&
        data.toString('ascii',8,16)==='WAVEfmt ' && data.readUInt32LE(16)===16 &&
        data.readUInt16LE(20)===1 && data.readUInt16LE(22)===1 && data.readUInt16LE(34)===16 &&
        data.toString('ascii',36,40)==='data' && data.readUInt32LE(40)===data.length-44,
    'invalid_audio','音频须为单声道 16 位 PCM WAV。');
    const rate=data.readUInt32LE(24), payload=data.length-44;
    requireValue([8000,16000,24000,44100,48000].includes(rate) && data.readUInt16LE(32)===2 &&
        data.readUInt32LE(28)===rate*2 && payload%2===0 && payload/(rate*2)<=120,
    'invalid_audio','音频采样率或时长不受支持，最长 120 秒。');
    return {data,width:1,height:1};
}
