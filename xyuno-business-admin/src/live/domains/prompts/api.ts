import { adminRequest, ApiError, type Row } from '../../infra/api';
export { ApiError } from '../../infra/api';

/** Keeps Prompt requests on the business session and business runtime API. */
export function createPromptClient(token: string) {
  return {
    async request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
      const operationId = body && typeof body === 'object' && 'operation_id' in body && typeof body.operation_id === 'string' ? body.operation_id : undefined;
      const result = await adminRequest(token, path.replace(/^\/prompts/, 'product/prompts'), body === undefined ? 'GET' : 'POST', body as Row | undefined, operationId);
      if (signal?.aborted) throw new DOMException('请求已取消', 'AbortError');
      return result as T;
    },
  };
}
export type PromptClient = ReturnType<typeof createPromptClient>;

export function isPromptResultUnknown(error: unknown) {
  return error instanceof ApiError && error.uncertain && error.status !== 409 && error.status !== 429;
}

export async function downloadPromptFile(client:PromptClient,id:string,version:number,format:'markdown'|'xml',mode:'template'|'filled',values?:object) {
  const result=await client.request<{text:string;issues:{severity:string;message:string}[];filename:string;content_type:string}>(`/prompts/${encodeURIComponent(id)}/versions/${version}/render`,{format,mode,...(mode==='filled'?{values}: {})});
  if(result.issues.some(issue=>issue.severity==='error'))throw new Error(result.issues.map(issue=>issue.message).join('；'));
  const url=URL.createObjectURL(new Blob([result.text],{type:result.content_type})),anchor=document.createElement('a');
  anchor.href=url;anchor.download=result.filename;anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
