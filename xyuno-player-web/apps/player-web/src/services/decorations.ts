import { shallowRef } from 'vue';
import { app } from '../../../../packages/web-shared/src/store';
import { productRequest, type ProductRow } from '../../../../packages/web-shared/src/services/product';
export const decorations=shallowRef<ProductRow[]>([]);
export async function refreshDecorations(){
  const key=app.key;
  if(!app.businessMode){decorations.value=[];return;}
  const result=await productRequest('/commerce/inventory');
  if(key===app.key)decorations.value=(result.items||[]).filter((row:ProductRow)=>row.equipped);
}
export function decorationStyles(){
  const style:Record<string,string>={};
  for(const row of decorations.value){
    const value=row.config?.value,slot=row.config?.slot;
    if(typeof value!=='string'||!CSS.supports('color',value))continue;
    const key={theme:'--accent',avatar_frame:'--decoration-frame',bubble:'--decoration-bubble'}[slot as string];
    if(key)style[key]=value;
  }
  return style;
}
