import { useId } from 'react'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select'
import type { Field } from '@/mock/schema'

// Layout from upstream UsersActionDialog: six-column form, right-aligned labels.
export function FormFields({fields,value,onChange,disabled=false}:{fields:Field[];value:Record<string,string>;onChange:(next:Record<string,string>)=>void;disabled?:boolean}){
 const prefix=useId()
 return <div className="space-y-4 px-0.5">{fields.map(field=>{
 const id=`${prefix}-${field.key}`
 return <div key={field.key} className="grid grid-cols-6 items-center gap-x-4 gap-y-1 space-y-0">
 <label id={`${id}-label`} htmlFor={id} className="col-span-2 text-end text-sm font-medium">{field.label}</label>
 <div className="col-span-4">{field.type==='select'?<Select value={value[field.key]} onValueChange={next=>onChange({...value,[field.key]:next})} disabled={disabled}><SelectTrigger id={id} className="w-full" aria-labelledby={`${id}-label`}><SelectValue/></SelectTrigger><SelectContent>{field.options?.map(option=><SelectItem key={option} value={option}>{option}</SelectItem>)}</SelectContent></Select>:field.type==='textarea'?<Textarea id={id} disabled={disabled} required={field.required} value={value[field.key]} onChange={e=>onChange({...value,[field.key]:e.target.value})} rows={4}/>:<Input id={id} type={field.type||'text'} disabled={disabled} required={field.required} min={field.type==='number'?0:undefined} step={field.type==='number'?'any':undefined} value={value[field.key]} onChange={e=>onChange({...value,[field.key]:e.target.value})}/>}</div>
 </div>})}</div>
}
