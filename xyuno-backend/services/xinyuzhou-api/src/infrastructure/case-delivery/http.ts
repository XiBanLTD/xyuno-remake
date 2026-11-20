import {CaseArchiveConflict,type CaseArchiveEvent} from '../../shared/case-archive.js';
import {BusinessError} from '../../shared/errors.js';

export interface CasePeer {origin: string; token: string; timeoutMs?: number}
export function caseHttp(peer: CasePeer) {
    const url = new URL('/internal/v1/case-events', peer.origin);
    if (Buffer.byteLength(peer.token)<32 || (url.protocol!=='https:' &&
        !(url.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))))
        throw Error('Case archive requires credentials and HTTPS or loopback');
    return async (event: CaseArchiveEvent) => {
        let confirmed = false;
        try {
            const response = await fetch(url,{method:'POST',redirect:'error',
                headers:{Authorization:'Bearer '+peer.token,'Content-Type':'application/json'},
                body:JSON.stringify(event),signal:AbortSignal.timeout(peer.timeoutMs ?? 5000)});
            if (response.ok) {
                const reply = await response.json() as {code?:string; data?:{event_id?:string}};
                confirmed = reply.code==='ok' && reply.data?.event_id===event.event_id;
            } else if (response.status===409) {
                const body=await response.json() as {code?:string};
                if (body.code==='archive_event_conflict' || body.code==='archive_identity_conflict')
                    throw new CaseArchiveConflict('Case archive evidence requires reconciliation');
            } else await response.body?.cancel();
        } catch (cause) {
            if (cause instanceof CaseArchiveConflict) throw cause;
            throw new BusinessError(504,'case_archive_result_unknown','送审存档未确认，请使用原请求核实。',
                {event_id:event.event_id});
        }
        if (!confirmed) throw new BusinessError(503,'case_archive_unconfirmed','送审存档未确认，请使用原请求核实。',
            {event_id:event.event_id});
    };
}
