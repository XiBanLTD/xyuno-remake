import { defaultTablePageSize } from "@xinyuzhou/admin-ui";
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { type ColumnDef, type ColumnFiltersState, type SortingState, type VisibilityState, flexRender, getCoreRowModel, getFacetedRowModel, getFacetedUniqueValues, getFilteredRowModel, getPaginationRowModel, getSortedRowModel, useReactTable } from '@tanstack/react-table'
import { Plus, Download } from 'lucide-react'
import { toast } from 'sonner'
import type { Module, RecordData } from '@/mock/schema'
import { useMock, exportCsv } from '@/mock/store'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableText, TableActions } from '@/components/ui/table'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { DataTableToolbar } from '@/components/data-table/toolbar'
import { DataTablePagination } from '@/components/data-table/pagination'
import { DataTableColumnHeader } from '@/components/data-table/column-header'
import { Badge, PageHeading } from '@/components/shared/ui'
import { GuardedDialog } from '@/components/shared/dialog'
import { FormFields } from '@/components/shared/form-fields'
import { RecordDialog, canRunAction } from './record-dialog'
import { ReviewWorkspace } from './review-workspace'
import { CatalogCards } from './catalog-cards'

export function Records({module}:{module:Module}){
 const {db,update}=useMock();const rows=db[module.id]||[];const search=useSearch({strict:false});const navigate=useNavigate()
 const [rowSelection,setRowSelection]=useState({});const [columnVisibility,setColumnVisibility]=useState<VisibilityState>({tenant:false});const [sorting,setSorting]=useState<SortingState>([])
 const [dialog,setDialog]=useState<{row?:RecordData;action:string}|null>(null);const [batch,setBatch]=useState(false);const [reason,setReason]=useState('');const [busy,setBusy]=useState(false)
 const [columnFilters,setColumnFilters]=useState<ColumnFiltersState>(()=>[...(search.status?[{id:'status',value:search.status}]:[]),...(search.tenant?[{id:'tenant',value:search.tenant}]:[])])
 const [globalFilter,setGlobalFilter]=useState(search.q||'');const [pagination,setPagination]=useState({pageIndex:Number(search.page||1)-1,pageSize:defaultTablePageSize})
 const open=(action:string,row?:RecordData)=>setDialog({action,row})
 const columns=useMemo<ColumnDef<RecordData>[]>(()=>[
  {id:'select',header:({table})=><Checkbox checked={table.getIsAllPageRowsSelected()||(table.getIsSomePageRowsSelected()&&'indeterminate')} onCheckedChange={v=>table.toggleAllPageRowsSelected(!!v)} aria-label="选择当前页"/>,cell:({row})=><Checkbox checked={row.getIsSelected()} onCheckedChange={v=>row.toggleSelected(!!v)} aria-label={`选择 ${row.original.name}`}/>,enableSorting:false,enableHiding:false},
  ...module.columns.map(([key,label]):ColumnDef<RecordData>=>({accessorKey:key,meta:{label},header:({column})=><DataTableColumnHeader column={column} title={label}/>,cell:({row})=>key==='status'?<Badge>{row.original.status}</Badge>:key==='name'?<button className="ps-3 text-left font-medium hover:underline" onClick={()=>open('查看详情',row.original)}><TableText interactive>{row.original.name}</TableText></button>:<TableText className="ps-3">{row.original[key]||'—'}</TableText>,filterFn:key==='status'?(row,id,value)=>value.includes(row.getValue(id)):undefined,enableSorting:key!=='status',enableHiding:key!=='name'&&key!=='status'})),
  {accessorKey:'tenant',meta:{label:'租户'},header:({column})=><DataTableColumnHeader column={column} title="租户"/>,cell:({row})=><TableText>{row.original.tenant}</TableText>,filterFn:(row,id,value)=>value.includes(row.getValue(id))},
  {id:'actions',header:'操作',enableHiding:false,cell:({row})=><TableActions><DropdownMenu modal={false}><DropdownMenuTrigger asChild><Button variant="link" className="px-0" aria-label={`${row.original.name} 操作`}>操作</Button></DropdownMenuTrigger><DropdownMenuContent align="end" className="w-40"><DropdownMenuItem onSelect={()=>open('查看详情',row.original)}>查看详情</DropdownMenuItem>{module.fields&&<DropdownMenuItem onSelect={()=>open('编辑',row.original)}>编辑</DropdownMenuItem>}{!!module.actions?.length&&<DropdownMenuSeparator/>}{module.actions?.map(a=><DropdownMenuItem key={a} disabled={!canRunAction(a,row.original)} className={/删除|停用|下架|驳回/.test(a)?'text-destructive!':''} onSelect={()=>open(a,row.original)}>{a}</DropdownMenuItem>)}</DropdownMenuContent></DropdownMenu></TableActions>}
 ],[module])
 const table=useReactTable({data:rows,columns,state:{sorting,rowSelection,columnVisibility,columnFilters,globalFilter,pagination},getRowId:r=>r.id,enableRowSelection:true,onRowSelectionChange:setRowSelection,onColumnVisibilityChange:setColumnVisibility,onSortingChange:setSorting,onColumnFiltersChange:setColumnFilters,onGlobalFilterChange:setGlobalFilter,onPaginationChange:setPagination,globalFilterFn:(row,_id,value)=>Object.values(row.original).some(v=>v.toLowerCase().includes(String(value).toLowerCase())),getCoreRowModel:getCoreRowModel(),getFilteredRowModel:getFilteredRowModel(),getSortedRowModel:getSortedRowModel(),getPaginationRowModel:getPaginationRowModel(),getFacetedRowModel:getFacetedRowModel(),getFacetedUniqueValues:getFacetedUniqueValues()})
 const previousFilter=useRef(JSON.stringify([globalFilter,columnFilters]))
 useEffect(()=>{const next=JSON.stringify([globalFilter,columnFilters]);if(next!==previousFilter.current){setRowSelection({});setPagination(p=>({...p,pageIndex:0}));previousFilter.current=next}},[globalFilter,columnFilters])
 useEffect(()=>{const max=Math.max(0,Math.ceil(table.getFilteredRowModel().rows.length/pagination.pageSize)-1);if(pagination.pageIndex>max)setPagination(p=>({...p,pageIndex:max}))},[rows,globalFilter,columnFilters,pagination.pageIndex,pagination.pageSize,table])
 useEffect(()=>{void navigate({to:'.',replace:true,search:{q:globalFilter||undefined,status:columnFilters.find(f=>f.id==='status')?.value as string[]|undefined,tenant:columnFilters.find(f=>f.id==='tenant')?.value as string[]|undefined,page:pagination.pageIndex+1}})},[globalFilter,columnFilters,pagination.pageIndex,navigate])
 const selected=table.getSelectedRowModel().rows.map(r=>r.original)
 if(module.id==='reviews')return <ReviewWorkspace module={module}/>
 return <>
 <PageHeading title={module.title} description={module.description}>{module.id==='accounts'&&<Button variant="outline" onClick={()=>exportCsv(table.getFilteredRowModel().rows.map(r=>r.original),module.columns)}><Download/>导出</Button>}{module.create&&<Button onClick={()=>open(module.create!)}>{module.create}<Plus/></Button>}</PageHeading>
 {module.id==='catalog'||module.id==='activities'?<CatalogCards module={module} rows={rows} onOpen={open}/>:<div className="flex flex-1 flex-col gap-4">
 <DataTableToolbar table={table} searchPlaceholder={module.id==='accounts'?'筛选用户…':'搜索记录…'} filters={[{columnId:'status',title:'状态',options:[...new Set(rows.map(r=>r.status))].map(s=>({label:s,value:s}))},{columnId:'tenant',title:'租户',options:[...new Set(rows.map(r=>r.tenant))].map(s=>({label:s,value:s}))}]}/>
 <div className="overflow-hidden rounded-md border"><Table><TableHeader>{table.getHeaderGroups().map(hg=><TableRow key={hg.id} className="group/row">{hg.headers.map(h=><TableHead key={h.id} className="bg-background whitespace-nowrap group-hover/row:bg-muted">{h.isPlaceholder?null:flexRender(h.column.columnDef.header,h.getContext())}</TableHead>)}</TableRow>)}</TableHeader><TableBody>{table.getRowModel().rows.length?table.getRowModel().rows.map(row=><TableRow key={row.id} data-state={row.getIsSelected()&&'selected'} className="group/row">{row.getVisibleCells().map(cell=><TableCell key={cell.id} className="bg-background whitespace-nowrap group-hover/row:bg-muted group-data-[state=selected]/row:bg-muted">{flexRender(cell.column.columnDef.cell,cell.getContext())}</TableCell>)}</TableRow>):<TableRow><TableCell colSpan={columns.length} className="h-24 text-center">没有找到相关记录。</TableCell></TableRow>}</TableBody></Table></div>
 <DataTablePagination table={table}/>
 {selected.length>0&&<div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground"><span>已选择 {selected.length} / {table.getFilteredRowModel().rows.length} 条记录</span>{module.id==='accounts'&&<Button size="sm" variant="destructive" onClick={()=>{setReason('');setBatch(true)}}>批量停用</Button>}<Button size="sm" variant="ghost" onClick={()=>setRowSelection({})}>取消选择</Button></div>}
 </div>}
 {dialog&&<RecordDialog key={`${dialog.action}-${dialog.row?.id||'new'}`} module={module} row={dialog.row} action={dialog.action} onClose={()=>setDialog(null)} onDone={()=>setRowSelection({})}/>}
 {batch&&<GuardedDialog title="批量停用账号" dirty={reason!==''} busy={busy} onClose={()=>setBatch(false)} footer={<Button type="submit" form="batch-suspend-form" variant="destructive" disabled={busy||!reason.trim()}>{busy?'正在处理…':'确认批量停用'}</Button>}><p className="text-sm text-muted-foreground">将处理 {selected.length} 个账号，已停用账号会被跳过。</p><form id="batch-suspend-form" onSubmit={async e=>{e.preventDefault();if(!reason.trim()||busy)return;setBusy(true);await new Promise(r=>setTimeout(r,650));const eligible=selected.filter(r=>r.status==='正常');update('accounts',eligible.map(r=>r.id),{status:'已停用',reason});toast.success(`已停用 ${eligible.length} 个，跳过 ${selected.length-eligible.length} 个`);setBusy(false);setBatch(false);setRowSelection({})}}><FormFields fields={[{key:'reason',label:'停用原因',type:'textarea',required:true}]} value={{reason}} onChange={v=>setReason(v.reason)} disabled={busy}/></form></GuardedDialog>}
 </>
}
