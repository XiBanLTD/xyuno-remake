import { onBeforeUnmount, onMounted, watch } from 'vue';
import { productRequest } from '../../../../packages/web-shared/src/services/product';

type Entry = {day:string;kind:'daily'|'makeup';points:number;streak:number;operation_id:string;rule_id?:string|null;rule_terms?:Record<string,number>|null};
export type CheckinState = {
  daily_free?:{limit:number;remaining:number|null;unlimited:boolean;signed_in:boolean};
  business_day:string;timezone:string;current_streak?:number;
  daily_plan?:boolean;membership_tier?:string|null;membership_points?:number;membership_claimed?:number;
  policy:{rule_id?:string;base_points:number;step_points:number;streak_cap:number;makeup_days:number;makeup_cost:number|null}|null;
  items:Entry[];
};

export function readCheckin():Promise<CheckinState> {
  return productRequest('/growth/checkin');
}

export function availableMakeupDates(state:CheckinState|undefined) {
  if(!state?.policy)return [];
  const signed=new Set(state.items.map(row=>row.day));
  const date=new Date(state.business_day+'T00:00:00Z');
  return Array.from({length:state.policy.makeup_days},()=>{
    date.setUTCDate(date.getUTCDate()-1);
    return date.toISOString().slice(0,10);
  }).filter(day=>!signed.has(day));
}

export function useCheckinRefresh(enabled:()=>boolean,refresh:()=>void) {
  let timer:number|undefined;
  function schedule(){
    window.clearTimeout(timer);
    if(document.hidden||!enabled())return;
    const dayMs=86_400_000, businessOffset=(8-4)*3_600_000;
    // The device clock only schedules a read. The server supplies the business day.
    timer=window.setTimeout(visible,dayMs-(Date.now()+businessOffset)%dayMs+50);
  }
  function visible(){
    schedule();
    if(!document.hidden&&enabled())refresh();
  }
  watch(enabled,schedule);
  onMounted(()=>{
    schedule();
    document.addEventListener('visibilitychange',visible);
  });
  onBeforeUnmount(()=>{
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange',visible);
  });
}
