import { useState,type ReactNode } from 'react';
import { DndContext,PointerSensor,useDraggable,useDroppable,useSensor,useSensors,type DragEndEvent } from '@dnd-kit/core';
import { GripVertical,LayoutGrid,List } from 'lucide-react';
import { Link,useSearchParams } from 'react-router-dom';
import { stages,type Deal,type DealHistory,type Lead,type Member,type Stage } from '@leadforge/shared';
import { RequestError,request,useData,useWorkspaceApi } from '../client';
import { Btn,Empty,Failure,Field,FormModal,Heading,Loading,Mark,Modal,Options,Status,dateLabel,money,useAction,value } from '../ui';
import { ConvertLead } from './leads';
import { TaskEditor } from './workspace';

const terminal=(stage:Stage)=>stage==='Won'||stage==='Lost';
const totals=(deals:Deal[])=>{
  const byCurrency=new Map<string,number>();
  for(const deal of deals)byCurrency.set(deal.currency,(byCurrency.get(deal.currency)||0)+deal.amount);
  return [...byCurrency].map(([currency,total])=>money(total,currency)).join(' · ')||'$0';
};
const age=(today:string,day:string)=>Math.max(0,Math.round((Date.parse(today)-Date.parse(day))/86400000));

export function Pipeline(){
  const api=useWorkspaceApi();
  const [params,setParams]=useSearchParams();
  const [search,setSearch]=useState('');
  const [owner,setOwner]=useState('');
  const [list,setList]=useState(false);
  const [creating,setCreating]=useState(false);
  const [convert,setConvert]=useState<Lead|null>(null);
  const [moving,setMoving]=useState<{deal:Deal;stage:Stage}|null>(null);
  const sensors=useSensors(useSensor(PointerSensor,{activationConstraint:{distance:6}}));
  const action=useAction();
  const query=useData<Deal[]>('/deals');
  const members=useData<Member[]>('/members');
  const candidates=useData<{items:Lead[]}>('/leads?status=Qualified&limit=100',creating);
  const deals=query.data||[];
  const visible=deals.filter(item=>(!owner||item.owner_id===owner)&&(item.company+' '+item.title).toLowerCase().includes(search.trim().toLowerCase()));
  const open=deals.filter(item=>!terminal(item.stage));
  function selectDeal(id:string){setParams(id?{deal:id}:{});}
  async function move(deal:Deal,stage:Stage,reason?:string){
    try{await api.fetch('/deals/'+deal.id+'/stage',request('PATCH',{stage,version:deal.version,reason}));}
    catch(error){if(error instanceof RequestError&&error.status===409)await api.refresh();throw error;}
    await api.refresh();
  }
  function drop(event:DragEndEvent){
    const deal=event.active.data.current?.deal as Deal|undefined;
    const stage=event.over?.id as Stage|undefined;
    if(!deal||!stage||stage===deal.stage)return;
    if(terminal(stage)||terminal(deal.stage))setMoving({deal,stage});
    else void action.run(()=>move(deal,stage));
  }
  return <>
    <Heading title="Deal pipeline" sub={open.length+' open '+(open.length===1?'opportunity':'opportunities')+' · '+totals(open)+' open value'}
      actions={<Btn primary onClick={()=>setCreating(true)}>Create deal</Btn>}/>
    <div className="filters board-filters"><input aria-label="Search deals" placeholder="Search deals..." value={search} onChange={e=>setSearch(e.target.value)}/>
      <div className="actions"><select aria-label="Deal owner" value={owner} onChange={e=>setOwner(e.target.value)}><option value="">All owners</option>
        {members.data?.map(member=><option key={member.id} value={member.id}>{member.name}</option>)}</select>
        <div className="segmented"><Btn className={!list?'active':''} aria-pressed={!list} onClick={()=>setList(false)}><LayoutGrid size={15}/>Board</Btn>
          <Btn className={list?'active':''} aria-pressed={list} onClick={()=>setList(true)}><List size={17}/>List</Btn></div></div></div>
    <Failure error={query.error||action.error}/>{query.isPending&&<Loading/>}
    {query.data&&(list?<div className="panel table-scroll">{visible.length?<table><thead><tr><th>Company</th><th>Deal</th><th>Stage</th><th>Value</th><th>Owner</th><th>Stage age</th></tr></thead><tbody>
      {visible.map(deal=><tr key={deal.id}><td><button className="text-button" onClick={()=>selectDeal(deal.id)}>{deal.company}</button></td>
        <td>{deal.title}</td><td><Status value={deal.stage}/></td><td>{money(deal.amount,deal.currency)}</td><td>{deal.owner}</td><td>{age(api.w.date,deal.stage_entered)}d</td></tr>)}</tbody></table>:<Empty>No deals match these filters.</Empty>}</div>
      :<DndContext id="deal-board" sensors={sensors} onDragEnd={drop}><div className="board-scroll"><div className="board">
        {stages.map(stage=><BoardColumn key={stage} stage={stage} deals={visible.filter(deal=>deal.stage===stage)}>{visible.filter(deal=>deal.stage===stage).map(deal=><DealCard key={deal.id} deal={deal} today={api.w.date} onOpen={()=>selectDeal(deal.id)}/>)}</BoardColumn>)}
      </div></div></DndContext>)}
    {params.get('deal')&&<DealDetail key={params.get('deal')} id={params.get('deal')!} onClose={()=>selectDeal('')} onMove={move}/>}
    {moving&&<ReasonDialog deal={moving.deal} stage={moving.stage} onClose={()=>setMoving(null)} onSubmit={reason=>move(moving.deal,moving.stage,reason)}/>}
    {creating&&<Modal title="Create deal" sub="Choose an unconverted qualified lead." onClose={()=>setCreating(false)}>
      <Failure error={candidates.error}/>{candidates.isPending&&<Loading/>}
      {candidates.data&&!candidates.data.items.some(lead=>!lead.deal_id)&&<Empty>No qualified leads are available to convert. <Link to="/leads">Open leads</Link></Empty>}
      {candidates.data?.items.filter(lead=>!lead.deal_id).map(lead=><button className="draft-row" key={lead.id} onClick={()=>{setCreating(false);setConvert(lead);}}><Mark name={lead.company}/><b>{lead.company}</b></button>)}
    </Modal>}
    {convert&&<ConvertLead lead={convert} onClose={()=>setConvert(null)}/>}
  </>;
}
function BoardColumn({stage,deals,children}:{stage:Stage;deals:Deal[];children:ReactNode}){
  const {setNodeRef,isOver}=useDroppable({id:stage});
  return <section ref={setNodeRef} className={'board-column '+(isOver?'drop-over':'')} aria-label={stage+' stage'}>
    <header><h2><i className={'stage-dot stage-'+stage.toLowerCase()}/>{stage}</h2><span>{deals.length}</span><p>{totals(deals)}</p></header>
    <div className="board-cards">{children}</div>
  </section>;
}
function DealCard({deal,today,onOpen}:{deal:Deal;today:string;onOpen:()=>void}){
  const {attributes,listeners,setNodeRef,transform,isDragging}=useDraggable({id:deal.id,data:{deal}});
  return <article className={'deal-card '+(isDragging?'dragging':'')} ref={setNodeRef} style={transform?{transform:'translate3d('+transform.x+'px,'+transform.y+'px,0)'}:undefined}>
    <div className="deal-card-title"><button className="cell-link" onClick={onOpen}><Mark name={deal.company}/><b>{deal.company}</b></button>
      <button type="button" {...attributes} {...listeners} tabIndex={-1} aria-hidden="true" className="icon-button drag-handle" title="Drag to another stage"><GripVertical size={15}/></button></div>
    <p>{deal.title}</p><div className="deal-card-value"><strong>{money(deal.amount,deal.currency)}</strong><small>{age(today,deal.stage_entered)}d in stage</small></div>
  </article>;
}
function ReasonDialog({deal,stage,onClose,onSubmit}:{deal:Deal;stage:Stage;onClose:()=>void;onSubmit:(reason:string)=>Promise<void>}){
  return <FormModal title={'Move deal to '+stage} sub={deal.company} submit="Move deal" onClose={onClose} onSubmit={async form=>{await onSubmit(value(form,'reason'));onClose();}}>
    <Field label="Reason"><textarea name="reason" required rows={3} maxLength={250}/></Field>
  </FormModal>;
}
function DealDetail({id,onClose,onMove}:{id:string;onClose:()=>void;onMove:(deal:Deal,stage:Stage,reason?:string)=>Promise<void>}){
  const api=useWorkspaceApi();
  const query=useData<Deal&{history:DealHistory[];probabilityHistory:{id:string;actor:string;created_at:string;
    previous:number;probability:number;reason:string}[]}>('/deals/'+id);
  const deal=query.data;
  const [stage,setStage]=useState<Stage|null>(null);
  const [reason,setReason]=useState('');
  const [editing,setEditing]=useState(false);
  const [task,setTask]=useState(false);
  const [createdTask,setCreatedTask]=useState('');
  const action=useAction();
  if(!deal)return <Modal title="Deal details" onClose={onClose}>{query.error?<Failure error={query.error}/>:<Loading/>}</Modal>;
  const selected=stage||deal.stage;
  const needsReason=selected!==deal.stage&&(terminal(selected)||terminal(deal.stage));
  if(task)return <TaskEditor link={{dealId:deal.id}} onClose={()=>setTask(false)} onSaved={setCreatedTask}/>;
  const editProbability=api.w.role!=='representative'&&!terminal(deal.stage);
  if(editing)return <FormModal title="Edit deal" sub={deal.company} onClose={()=>setEditing(false)} onSubmit={async form=>{
    const entered=Math.round(Number(value(form,'probability'))*100)/10000;
    const probability=!editProbability?undefined:form.has('resetProbability')?null:entered===deal.probability?undefined:entered;
    await api.fetch('/deals/'+deal.id,request('PATCH',{title:value(form,'title'),amount:Number(value(form,'value')),currency:value(form,'currency'),
      probability,probabilityReason:value(form,'probabilityReason')||undefined,expectedClose:value(form,'close')||null,version:deal.version}));
    await api.refresh();setEditing(false);
  }}>
    <Field label="Deal title"><input name="title" defaultValue={deal.title} required/></Field>
    <div className="form-grid"><Field label="Deal value"><input name="value" type="number" min={0} step=".01" defaultValue={deal.amount} required/></Field>
      <Field label="Currency"><input name="currency" maxLength={3} pattern="[A-Z]{3}" defaultValue={deal.currency} required/></Field>
      <Field label="Probability (%)"><input name="probability" type="number" min={0} max={100} step=".01" defaultValue={Math.round(deal.probability*10000)/100} required readOnly={!editProbability}/></Field>
      <Field label="Expected close"><input name="close" type="date" defaultValue={deal.expected_close||''}/></Field></div>
    {editProbability&&<>
      {deal.probability_overridden&&<label className="integration-row"><span>Restore the stage default</span><input name="resetProbability" type="checkbox"/></label>}
      <Field label="Reason if changing probability"><input name="probabilityReason" maxLength={250}/></Field>
    </>}
  </FormModal>;
  return <Modal title={deal.company} sub={deal.title} wide onClose={onClose} footer={<>
    <Btn onClick={()=>setTask(true)}>Add follow-up</Btn><Btn onClick={()=>setEditing(true)}>Edit deal</Btn>
    <Btn primary disabled={selected===deal.stage||action.busy||(needsReason&&!reason.trim())} onClick={()=>void action.run(async()=>{
      await onMove(deal,selected,reason.trim()||undefined);setStage(null);setReason('');
    })}>{action.busy?'Moving…':'Move deal'}</Btn></>}>
    <Failure error={action.error}/>
    {createdTask&&<div className="notice" role="status">Follow-up created. <Link to={'/tasks?task='+createdTask}>Open follow-up</Link></div>}
    <div className="section-head"><Link to={'/leads/'+deal.lead_id} onClick={onClose} className="text-button">Open linked lead</Link><Status value={deal.stage}/></div>
    <dl className="facts compact"><div><dt>Deal value</dt><dd>{money(deal.amount,deal.currency)}</dd></div><div><dt>Owner</dt><dd>{deal.owner}</dd></div>
      <div><dt>Expected close</dt><dd>{deal.expected_close?dateLabel(deal.expected_close):'Unscheduled'}</dd></div><div><dt>Probability</dt><dd>{Math.round(deal.probability*100)}%{deal.probability_overridden?' · Manual override':''}</dd></div></dl>
    <div className="form-stack"><Field label="Move to stage"><select value={selected} disabled={action.busy} onChange={e=>{setStage(e.target.value as Stage);setReason('');}}><Options items={stages}/></select></Field>
      {needsReason&&<><p className="muted">Add a reason to close or reopen this deal.</p>
        <Field label="Reason"><textarea value={reason} onChange={e=>setReason(e.target.value)} rows={2} maxLength={250} required/></Field></>}</div>
    <div className="deal-history"><h3>Stage history</h3>{deal.history.map(item=><div key={item.id}><b>{item.from_stage?item.from_stage+' → ':''}{item.stage}</b>
      <small className="block muted">{dateLabel(item.moved_on)} · {item.actor}{item.reason?' · '+item.reason:''}</small></div>)}</div>
    {deal.probabilityHistory.length>0&&<details className="decision-details">
      <summary>Probability history</summary>
      {deal.probabilityHistory.map(item=><div key={item.id} className="integration-row"><b>
        {Math.round(item.previous*10000)/100}% → {Math.round(item.probability*10000)/100}%</b>
        <span>{item.reason}<small className="block muted">{dateLabel(item.created_at,{dateStyle:'medium'})} · {item.actor}</small></span></div>)}
    </details>}
  </Modal>;
}
