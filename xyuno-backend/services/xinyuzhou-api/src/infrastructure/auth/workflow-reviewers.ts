import { BusinessError, requireValue } from '../../business/rules.js';
import type { Scope } from '../../business/ports/case-archive.js';
export function reviewerDirectory(management:string,authorization:string|undefined,actor:Scope) {
    return async (tenant:string,ids:string[])=>{
        // The entrance already checked the current operator's active identity.
        const others=ids.filter(id=>id!==actor.id || (actor.role!=='superadmin' && actor.tenant_id!==tenant));
        for(const id of others){
            let res:Response;
            try {
                res=await fetch(new URL('/api/admin-users/'+encodeURIComponent(id),management),{headers:{Authorization:authorization??''},
                    redirect:'error',signal:AbortSignal.timeout(5000)});
            }catch{throw new BusinessError('unavailable','management_unavailable','暂时无法校验审核人员。');}
            if(!res.ok){
                await res.body?.cancel();
                if(res.status>=500) throw new BusinessError('unavailable','management_unavailable','暂时无法校验审核人员。');
                throw new BusinessError('forbidden','invalid_reviewer','所选人员不存在或不在您的管理范围内。');
            }
            const person=await res.json();
            requireValue(person.id===id && person.disabled===false && (person.role==='superadmin' ||
                (['admin','dealer'].includes(person.role) && (person.tenant_id||person.id)===tenant)),
                'invalid_reviewer','审核人员未启用或不属于所选租户。');
        }
    };
}
