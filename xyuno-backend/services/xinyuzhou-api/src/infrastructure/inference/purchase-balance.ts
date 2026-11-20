import type { InferenceCredential } from '../../business/ports/inference.js';
export function deepSeekBalance(credential:InferenceCredential) {
    return async (sealed:string,unit:string)=>{
        const response=await fetch('https://api.deepseek.com/user/balance',{headers:{Authorization:'Bearer '+credential.open(sealed)},redirect:'error',signal:AbortSignal.timeout(8000)});
        if(!response.ok) throw Error('Balance unavailable');
        const data=await response.json();
        const row=Array.isArray(data.balance_infos) && data.balance_infos.find((item:{currency:string})=>item.currency===unit);
        if(!row || typeof data.is_available!=='boolean' || ![row.total_balance,row.topped_up_balance,row.granted_balance].every(v=>typeof v==='string' && /^-?\d{1,16}(\.\d{1,8})?$/.test(v))) throw Error('Invalid balance');
        return {balance:row.total_balance,paid:row.topped_up_balance,granted:row.granted_balance,available:data.is_available};
    };
}
