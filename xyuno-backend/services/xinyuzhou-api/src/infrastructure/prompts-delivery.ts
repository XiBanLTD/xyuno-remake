import type { ModelConnection,PromptDeliveryTransport,PromptEnvelope } from '../business/ports/prompt-delivery.js';
/** Only the fixed Prompt envelope is sent; remote URLs come from saved administrator configuration. */
export class HttpPromptDeliveryTransport implements PromptDeliveryTransport {
    async send(connection:ModelConnection,delivery:'json'|'file',envelope:PromptEnvelope) {
        const signal=AbortSignal.timeout(connection.timeout_ms);
        const headers:Record<string,string>={Authorization:`Bearer ${connection.credential}`,'Idempotency-Key':envelope.operation_id};
        let body:string|FormData;
        if(delivery==='json'){
            headers['Content-Type']='application/json';body=JSON.stringify(envelope);
        }else{
            const {content,...metadata}=envelope;
            body=new FormData();body.append('metadata',JSON.stringify(metadata));
            body.append('file',new Blob([content],{type:envelope.content_type}),envelope.filename);
        }
        try{
            const response=await fetch(delivery==='json'?connection.json_url:connection.file_url,{method:'POST',headers,body,signal,redirect:'error'});
            const reader=response.body?.getReader();let raw='';
            if(!reader)return {status:'unknown' as const,error:'接收端未提供确认回执，请按原操作编号核对。'};
            const decoder=new TextDecoder();let bytes=0;
            try{while(true){const chunk=await reader.read();if(chunk.done)break;bytes+=chunk.value.length;if(bytes>16384){await reader.cancel();return {status:'unknown' as const,error:'接收端回执过大，发送结果未确认。'};}raw+=decoder.decode(chunk.value,{stream:true});}raw+=decoder.decode();}finally{reader.releaseLock();}
            let receipt:Record<string,unknown>;try{receipt=JSON.parse(raw);}catch{return {status:'unknown' as const,error:'接收端回执无效，发送结果未确认。'};}
            if(!receipt||receipt.operation_id!==envelope.operation_id||receipt.checksum!==envelope.checksum)return {status:'unknown' as const,error:'接收端回执与原操作编号或内容校验值不匹配。'};
            if(response.ok&&receipt.status==='received')return {status:'received' as const,error:null};
            if(!response.ok&&receipt.status==='rejected')return {status:'failed' as const,error:'接收端明确拒绝本次提示词发送。'};
            return {status:'unknown' as const,error:'接收端尚未确认接收结果，请联系接收端核对原操作编号。'};
        }catch{return {status:'unknown' as const,error:'请求超时或连接中断，发送结果未确认。禁止自动重复发送，请联系接收端核对操作编号和内容校验值。'};}
    }
}
