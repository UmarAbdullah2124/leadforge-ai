import { useState } from 'react';
import { Check,Inbox,Settings } from 'lucide-react';
import { Link,useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { messageDirections,priorities,replyFields,roles,type Activity,type Deal,type Lead,type Member,type Permission,type ReplyAnalysis,type ReplyField,type ReplyReview,type Role,type Task } from '@leadforge/shared';
import { RequestError,request,useAccount,useData,useWorkspaceApi } from '../client';
import { Badge,Btn,Empty,Failure,Field,FormModal,Heading,Loading,Mark,Modal,Options,OutreachPermissionField,Status,activityTimeLabel,dateLabel,useAction,value } from '../ui';
import { JobProgress } from './outreach';
import { GmailInbox } from './google';
import { WorkspaceOperations } from './operations';
import { AccountPrivacy,WorkspacePrivacy } from './privacy';

type TaskLink={leadId?:string;dealId?:string};
export function TaskEditor({link,task,suggestedTitle,onClose,onSaved}:{
  link?:TaskLink;task?:Task;suggestedTitle?:string;onClose:()=>void;onSaved?:(taskId:string)=>void;
}){
  const api=useWorkspaceApi();
  const members=useData<Member[]>('/members',api.w.role!=='representative');
  const leads=useData<{items:Lead[]}>('/leads?limit=100',!link&&!task);
  const deals=useData<Deal[]>('/deals',!link&&!task);
  return <FormModal title={task?'Edit follow-up':'Add follow-up'} submit={task?'Save changes':'Create follow-up'} onClose={onClose} onSubmit={async form=>{
    const relation=value(form,'link');
    const target=link||(relation.startsWith('deal:')?{dealId:relation.slice(5)}:relation?{leadId:relation.slice(5)}:{});
    const result=await api.fetch<{id:string}>('/tasks'+(task?'/'+task.id:''),request(task?'PATCH':'POST',
      {...target,title:value(form,'title'),due:value(form,'due'),priority:value(form,'priority'),owner:value(form,'owner')||undefined}));
    await api.refresh();
    onSaved?.(result.id);
    onClose();
  }}>
    <Field label="Task title"><input name="title" required defaultValue={task?.title||suggestedTitle} maxLength={250}/></Field>
    <div className="form-grid"><Field label="Due date"><input name="due" type="date" defaultValue={task?.due||api.w.date} required/></Field>
      <Field label="Priority"><select name="priority" defaultValue={task?.priority||'Medium'}><Options items={priorities}/></select></Field></div>
    {!link&&!task&&<Field label="Link to lead or deal"><select name="link"><option value="">No linked record</option>
      <optgroup label="Leads">{leads.data?.items.map(item=><option key={item.id} value={'lead:'+item.id}>{item.company}</option>)}</optgroup>
      <optgroup label="Deals">{deals.data?.map(item=><option key={item.id} value={'deal:'+item.id}>{item.company} · {item.title}</option>)}</optgroup></select></Field>}
    {api.w.role!=='representative'&&<Field label="Assign to"><select name="owner" defaultValue={task?.owner_id||''}><option value="">Myself</option>
      {members.data?.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>}
  </FormModal>;
}
export function Tasks(){
  const api=useWorkspaceApi();
  const query=useData<Task[]>('/tasks');
  const [params,setParams]=useSearchParams();
  const [creating,setCreating]=useState(false);
  const [editing,setEditing]=useState<Task|null>(null);
  const action=useAction();
  const filter=params.get('filter')||'All';
  const linkedId=params.get('task');
  const linkedTask=query.data?.find(task=>task.id===linkedId);
  function state(task:Task){return task.completed_on?'Completed':task.due<api.w.date?'Overdue':task.due===api.w.date?'Today':'Upcoming';}
  function completionButton(task:Task) {
    return <Btn primary={task.id===linkedId&&!task.completed_on} disabled={action.busy} onClick={()=>void action.run(async()=>{
      await api.fetch('/tasks/'+task.id,request('PATCH',{completed:!task.completed_on}));
      await api.refresh();
    })}>{task.completed_on?'Reopen':<><Check size={16}/>Complete</>}</Btn>;
  }
  function linkedRecord(task:Task) {
    if(!task.deal_id&&!task.lead_id)return null;
    return <Link className="block muted" to={task.deal_id?'/pipeline?deal='+task.deal_id:'/leads/'+task.lead_id}>
      {task.company||'Open linked record'}
    </Link>;
  }
  return <>
    <Heading title="Follow-up tasks" sub={dateLabel(api.w.date,{weekday:'long',month:'long',day:'numeric',year:'numeric'})}
      actions={<Btn primary onClick={()=>setCreating(true)}>Add follow-up</Btn>}/>
    {linkedId?<div className="filters"><Link to="/tasks" className="btn">Show all tasks</Link></div>
      :<div className="filters"><select aria-label="Task filter" value={filter} onChange={e=>setParams(e.target.value==='All'?{}:{filter:e.target.value})}>
        <Options items={['All','Overdue','Today','Upcoming','Completed']}/></select></div>}
    <Failure error={query.error||action.error}/>{query.isPending&&<Loading/>}
    {query.data&&linkedId&&(linkedTask?<section className="panel section" aria-label="Linked follow-up">
      <div className="section-head"><div><h2>{linkedTask.title}</h2>{linkedRecord(linkedTask)}</div><Status value={state(linkedTask)}/></div>
      <dl className="facts compact"><div><dt>Due</dt><dd>{dateLabel(linkedTask.due)}</dd></div>
        <div><dt>Owner</dt><dd>{linkedTask.owner}</dd></div></dl>
      <div className="actions">{completionButton(linkedTask)}<Btn onClick={()=>setEditing(linkedTask)}>Edit follow-up</Btn></div>
    </section>:<Empty>This follow-up is unavailable in the current workspace.</Empty>)}
    {query.data&&!linkedId&&<div className="panel table-scroll"><table><thead><tr><th>Task</th><th>Due</th><th>Owner</th><th>Priority</th><th>Status</th><th>Actions</th></tr></thead>
      <tbody>{query.data.filter(item=>filter==='All'||state(item)===filter).map(task=><tr key={task.id}>
        <td><button className="text-button" onClick={()=>setEditing(task)}>{task.title}</button>
          {linkedRecord(task)}</td>
        <td>{dateLabel(task.due)}</td><td>{task.owner}</td><td>{task.priority}</td>
        <td><Status value={state(task)}/></td><td>{completionButton(task)}</td>
      </tr>)}</tbody></table>
      {!query.data.some(item=>filter==='All'||state(item)===filter)&&<Empty>No tasks match this filter.</Empty>}
    </div>}
    {creating&&<TaskEditor onClose={()=>setCreating(false)}/>}
    {editing&&<TaskEditor task={editing} onClose={()=>setEditing(null)}/>}
  </>;
}

interface Company { id:string;name:string;website:string|null;notes:string }
interface Contact { id:string;name:string;email:string;company_id:string;company:string;title:string|null;phone:string|null;notes:string;permission:Permission;lead_id:string|null }
export function Directory({kind}:{kind:'contacts'|'companies'}){
  const api=useWorkspaceApi();
  const q=useData<{contacts:Contact[];companies:Company[]}>('/directory');
  const [search,setSearch]=useState('');
  const [editing,setEditing]=useState<Company|Contact|'new'|null>(null);
  const contacts=kind==='contacts';
  const singular=contacts?'contact':'company';
  const listed=(q.data?.[kind]||[]).filter(item=>(item.name+('email' in item?' '+item.email+' '+item.company:'')).toLowerCase().includes(search.toLowerCase()));
  const current=editing&&editing!=='new'?editing:null;
  const contact=current&&'email' in current?current:null;
  const company=current&&'website' in current?current:null;
  return <>
    <Heading title={contacts?'Contacts':'Companies'} sub={contacts?'People and their outreach information':'Organizations in this workspace'}
      actions={api.w.role!=='representative'&&<Btn primary onClick={()=>setEditing('new')}>Add {singular}</Btn>}/>
    <div className="filters"><input placeholder={'Search '+kind+'...'} aria-label={'Search '+kind} value={search} onChange={e=>setSearch(e.target.value)}/></div>
    <Failure error={q.error}/>{q.isPending&&<Loading/>}
    {q.data&&<div className="panel table-scroll">{listed.length?<table>
      <thead><tr><th>Name</th>{contacts?<><th>Company</th><th>Email</th><th>Phone</th><th>Permission</th></>:<><th>Website</th><th>Contacts</th></>}<th>Actions</th></tr></thead>
      <tbody>{listed.map(item=><tr key={item.id}><td><span className="cell-link"><Mark name={item.name}/><b>{item.name}</b></span></td>
        {'email' in item?<><td>{item.company}</td><td>{item.email}</td><td>{item.phone||'—'}</td><td><Status value={item.permission}/></td></>
          :<><td>{item.website?<a href={item.website} target="_blank" rel="noreferrer">{item.website}</a>:'—'}</td><td>{q.data!.contacts.filter(contact=>contact.company_id===item.id).length}</td></>}
        <td><div className="actions">{('lead_id' in item&&item.lead_id)&&<Link className="btn" to={'/leads/'+item.lead_id}>Open lead</Link>}
          <Btn onClick={()=>setEditing(item)}>{api.w.role==='representative'&&!('lead_id' in item&&item.lead_id)?'View':'Edit'}</Btn></div></td></tr>)}</tbody>
    </table>:<Empty>No {kind} match this search.</Empty>}</div>}
    {editing&&<FormModal title={(current?'Edit ':'Add ')+singular} submit={current?'Save changes':'Add '+singular} onClose={()=>setEditing(null)} onSubmit={async form=>{
      const common={name:value(form,'name'),notes:value(form,'notes')};
      const body=contacts?{...common,email:value(form,'email'),companyId:value(form,'companyId')||undefined,title:value(form,'title')||null,phone:value(form,'phone')||null,permission:value(form,'permission')}
        :{...common,website:value(form,'website')||null};
      await api.fetch('/'+kind+(current?'/'+current.id:''),request(current?'PATCH':'POST',body));await api.refresh();setEditing(null);
    }}>
      <Field label="Name"><input name="name" required defaultValue={current?.name}/></Field>
      {contacts?<><Field label="Email"><input type="email" name="email" required defaultValue={contact?.email}/></Field>
        {!current&&<Field label="Company"><select name="companyId" required><option value="">Select company</option>{q.data?.companies.map(item=><option value={item.id} key={item.id}>{item.name}</option>)}</select></Field>}
        <div className="form-grid"><Field label="Title"><input name="title" defaultValue={contact?.title||''}/></Field>
          <Field label="Phone"><input name="phone" type="tel" defaultValue={contact?.phone||''}/></Field></div>
        <OutreachPermissionField permission={contact?.permission}/></>
        :<Field label="Website"><input name="website" type="url" placeholder="https://" defaultValue={company?.website||''}/></Field>}
      <Field label="Notes"><textarea name="notes" rows={4} defaultValue={current?.notes}/></Field>
    </FormModal>}
  </>;
}
export function InboxView(){
  const api=useWorkspaceApi();
  const query=useData<Activity[]>('/activities');
  const [recording,setRecording]=useState(false);
  const [current,setCurrent]=useState<Activity|null>(null);
  const leads=useData<{items:Lead[]}>('/leads?limit=100',recording);
  const now=new Date();
  const localTime=new Date(now.getTime()-now.getTimezoneOffset()*60_000).toISOString().slice(0,16);
  const messageTime=(item:Activity)=>activityTimeLabel(item,api.w.timezone);
  return <>
    <Heading title="Inbox" sub="Review incoming conversations and recorded outreach." actions={<Btn primary onClick={()=>setRecording(true)}>Record conversation</Btn>}/>
    <GmailInbox/>
    <Failure error={query.error}/>{query.isPending&&<Loading/>}
    {query.data&&<section className="panel section">
      {query.data.length?query.data.map(item=><button className="draft-row" key={item.id} onClick={()=>setCurrent(item)}><span className="mark tone-0"><Inbox size={19}/></span>
        <span><b>{item.title}</b><small className="block muted">{item.company} · {item.direction||item.source}</small></span><small className="muted">{messageTime(item)}</small></button>)
        :<Empty>No conversations recorded.</Empty>}
    </section>}
    {current&&<Modal title={current.title} sub={[current.company,current.direction||current.source,messageTime(current),current.direction&&api.w.timezone].filter(Boolean).join(' · ')} onClose={()=>setCurrent(null)} wide footer={<>
      <Link className="btn" to={'/leads/'+current.lead_id}>Review qualification</Link><Link className="btn primary" to={'/leads/'+current.lead_id+'?tab=drafts'}>Prepare reply</Link></>}>
      <p className="preserve">{current.body}</p>
      {(current.direction==='Incoming'||(!current.direction&&current.source==='Incoming email'))&&<ReplyAnalysisPanel key={current.id} message={current}/>}
    </Modal>}
    {recording&&<FormModal title="Record conversation" submit="Save conversation" onClose={()=>setRecording(false)} onSubmit={async form=>{
      const occurredAt=new Date(value(form,'time'));
      const saved=await api.fetch<Activity>('/activities',request('POST',{leadId:value(form,'lead'),title:value(form,'title'),
        body:String(form.get('body')??''),direction:value(form,'direction'),occurredAt:occurredAt.toISOString()}));
      setRecording(false);
      setCurrent(saved);
      await api.refresh();
    }}>
      <Failure error={leads.error}/>
      <Field label="Lead"><select name="lead" required><option value="">Select a lead</option>{leads.data?.items.map(lead=><option value={lead.id} key={lead.id}>{lead.company}</option>)}</select></Field>
      <Field label="Subject"><input name="title" maxLength={250} required/></Field>
      <div className="form-grid">
        <Field label="Message direction"><select name="direction" defaultValue="Incoming"><Options items={messageDirections}/></select></Field>
        <Field label="Message date and time (local)"><input name="time" type="datetime-local" defaultValue={localTime} required/></Field>
      </div>
      <Field label="Original text"><textarea name="body" rows={7} maxLength={30_000} required/></Field>
    </FormModal>}
  </>;
}

const replyLabels:Record<ReplyField,string>={requirements:'Requirements',budget:'Budget',timeline:'Timeline',objections:'Objections'};

function ReplyAnalysisPanel({message}:{message:Activity}){
  const api=useWorkspaceApi();
  const path='/activities/'+message.id+'/reply-analysis';
  const query=useData<ReplyReview>(path);
  const action=useAction();
  const [queuedJob,setQueuedJob]=useState('');
  const [addingTask,setAddingTask]=useState(false);
  const [createdTask,setCreatedTask]=useState('');
  const data=query.data;
  const job=data?.job;
  const jobId=queuedJob||job?.id;
  const analysis=job?.result?.analysis;
  return <section className="reply-analysis" aria-label="Reply analysis">
    <h3>Reply analysis</h3>
    <Failure error={query.error||action.error}/>
    {query.isPending&&<Loading/>}
    {query.error&&<Btn onClick={()=>void query.refetch()}>Reload analysis</Btn>}
    {data?.optOutQuote&&<OptOutRecommendation activityId={message.id} quote={data.optOutQuote} optedOut={data.permission==='Opted out'}/>}
    {data?.archived&&<p className="muted">Restore the lead to analyze the reply or update lead details.</p>}
    {data&&!jobId&&!data.archived&&<Btn primary disabled={action.busy} onClick={()=>void action.run(async()=>{
      const item=await api.fetch<{id:string}>(path,request('POST',{},crypto.randomUUID()));
      setQueuedJob(item.id);
    })}>Analyze reply</Btn>}
    {jobId&&(!analysis||queuedJob)&&<JobProgress id={jobId} onRetry={setQueuedJob} onComplete={async()=>{
      await query.refetch();
      setQueuedJob('');
    }}/>}
    {analysis&&data&&job&&<>
      <p className="muted">{analysis.provider}</p>
      <ReplyFieldsReview key={job.id} data={data} analysis={analysis} onSave={(version,fields)=>void action.run(async()=>{
        try {await api.fetch(path+'/review',request('POST',{jobId:job.id,version,fields}));}
        catch(error) {
          if(error instanceof RequestError&&error.status===409) await query.refetch();
          throw error;
        }
        await api.refresh();
      })} onReload={action.clear} busy={action.busy}/>
    </>}
    {data&&!data.archived&&<div className="actions"><Btn onClick={()=>setAddingTask(true)}>Add follow-up</Btn></div>}
    {createdTask&&<div className="notice" role="status">Follow-up created. <Link to={'/tasks?task='+createdTask}>Open follow-up</Link></div>}
    {addingTask&&<TaskEditor link={{leadId:message.lead_id}} suggestedTitle={('Follow up on '+message.title).slice(0,250)} onSaved={setCreatedTask} onClose={()=>setAddingTask(false)}/>}
  </section>;
}

function OptOutRecommendation({activityId,quote,optedOut}:{activityId:string;quote:string;optedOut:boolean}){
  const api=useWorkspaceApi();
  const action=useAction();
  const [confirming,setConfirming]=useState(false);
  function close(){
    if(action.busy) return;
    action.clear();
    setConfirming(false);
  }
  return <div className="reply-field">
    <strong>Opt-out requested</strong>
    <blockquote className="source-quote">{quote}</blockquote>
    {optedOut
      ? <p className="notice" role="status">This contact is opted out. Outreach is blocked.</p>
      : <div className="actions"><Btn onClick={()=>setConfirming(true)}>Review opt-out</Btn></div>}
    {confirming&&<Modal title="Confirm outreach opt-out?" onClose={close} footer={<>
      <Btn disabled={action.busy} onClick={close}>Cancel</Btn>
      <Btn primary disabled={action.busy||optedOut} onClick={()=>void action.run(async()=>{
        await api.fetch('/activities/'+activityId+'/opt-out',request('POST',{confirmed:true}));
        setConfirming(false);
        await api.refresh();
      })}>{action.busy?'Saving…':'Confirm opt-out'}</Btn>
    </>}>
      <Failure error={action.error}/>
      <p>Mark this contact as opted out and block outreach, including previously approved drafts.</p>
      <blockquote className="source-quote">{quote}</blockquote>
    </Modal>}
  </div>;
}

function ReplyFieldsReview({analysis,data,onSave,onReload,busy}:{analysis:ReplyAnalysis;
  data:ReplyReview;onSave:(version:string,fields:ReplyField[])=>void;onReload:()=>void;busy:boolean}){
  const [baseline,setBaseline]=useState({version:data.version,confirmed:data.confirmed});
  const [fields,setFields]=useState<ReplyField[]>([]);
  const reviewable=!data.review&&!data.archived;
  const confirmed=reviewable?baseline.confirmed:data.confirmed;
  return <div className="form-stack reply-fields">
    {replyFields.map(field=>{
      const suggestion=analysis[field];
      const budget=field==='budget'?analysis.budget:null;
      const excerpt=typeof suggestion==='string'?suggestion:budget?.quote;
      const current=field==='budget'&&confirmed.budget!=null?
        [confirmed.currency,confirmed.budget].filter(item=>item!=null).join(' '):confirmed[field];
      return <div className="reply-field" key={field}>
        <strong>{replyLabels[field]}</strong>
        <small className="block muted">Current lead value · {current??'Unknown'}</small>
        {budget&&<p>{budget.currency||'Currency unknown'} · {budget.amount.toLocaleString('en-US')}</p>}
        {excerpt?<blockquote className="source-quote">{excerpt}</blockquote>:<p className="muted">No supporting quote</p>}
        {reviewable&&suggestion!=null&&<label className="reply-choice">
          <input type="checkbox" checked={fields.includes(field)} onChange={event=>setFields(event.target.checked?[...fields,field]:fields.filter(item=>item!==field))}/>
          Apply {replyLabels[field].toLowerCase()}
        </label>}
      </div>;
    })}
    {data.review&&<p className="notice" role="status">Reviewed by {data.review.reviewer}. Updated {data.review.fields.map(field=>replyLabels[field].toLowerCase()).join(', ')}.</p>}
    {reviewable&&<div className="actions">
      <Btn primary disabled={!fields.length||busy||baseline.version!==data.version} onClick={()=>onSave(baseline.version,fields)}>Apply selected updates</Btn>
      {baseline.version!==data.version&&<Btn onClick={()=>{
        setBaseline({version:data.version,confirmed:data.confirmed});
        setFields([]);
        onReload();
      }}>Reload lead values</Btn>}
    </div>}
  </div>;
}
export function SettingsView(){
  const api=useWorkspaceApi();
  const account=useAccount();
  const query=useQueryClient();
  const canEdit=api.w.role==='owner'&&!account.hostedDemo;
  const data=useData<{members:Member[];audit:{id:string;action:string;actor:string;created_at:string}[];
    invitations:{id:string;email:string;role:string;expires_at:string;used_at:string|null}[];ai:string}>('/settings');
  const [edit,setEdit]=useState(false);
  const [invite,setInvite]=useState(false);
  const [invitation,setInvitation]=useState('');
  const [member,setMember]=useState<Member|null>(null);
  const action=useAction();
  return <>
    <Heading title="Workspace settings" sub={api.w.name} actions={<Btn onClick={account.logout}>Sign out</Btn>}/>
    <Failure error={data.error}/>{data.isPending&&<Loading/>}
    <div className="settings-grid">
      <section className="panel section"><div className="section-head"><h2>Workspace</h2>{canEdit&&<Btn onClick={()=>setEdit(true)}><Settings size={16}/>Edit settings</Btn>}</div>
        <dl className="facts compact"><div><dt>Name</dt><dd>{api.w.name}</dd></div><div><dt>Timezone</dt><dd>{api.w.timezone}</dd></div></dl>
        <h3>Integrations</h3><div className="integration-row"><span>AI provider</span><Badge>{data.data?.ai||'Checking…'}</Badge></div>
        <div className="integration-row"><span>Outreach email</span><Badge tone="green">Simulated by default</Badge></div>
        <div className="integration-row"><span>Gmail and Google Calendar</span><Link to="/automations#google-integrations">Manage Google integrations</Link></div>
      </section>
      <section className="panel section"><div className="section-head"><h2>Members</h2>{canEdit&&<Btn primary onClick={()=>setInvite(true)}>Invite member</Btn>}</div>
        {data.data?.members.map(item=><div className="integration-row" key={item.id}><span><b>{item.name}</b><small className="block muted">{item.email}</small></span>
          <div className="actions"><Badge tone="gray">{item.role}</Badge>{canEdit&&item.id!==account.session.user.id&&<Btn onClick={()=>setMember(item)}>Manage</Btn>}</div></div>)}
        {canEdit&&!!data.data?.invitations.length&&<><h3>Invitations</h3>{data.data.invitations.map(item=><div className="integration-row" key={item.id}><span>{item.email}<small className="block muted">{item.role} · {item.used_at?'Accepted':'Expires '+dateLabel(item.expires_at)}</small></span></div>)}</>}
      </section>
    </div>
    {api.w.role!=='representative'&&<WorkspaceOperations canEdit={canEdit&&!account.publicDemo}/>}
    <WorkspacePrivacy/><AccountPrivacy/>
    {api.w.role!=='representative'&&<section className="panel section audit"><h2>Audit log</h2>{data.data?.audit.length?data.data.audit.map(item=><div className="integration-row" key={item.id}><b>{item.action}</b>
      <span className="muted">{item.actor} · {dateLabel(item.created_at)}</span></div>):<Empty>No workspace changes recorded.</Empty>}</section>}
    {edit&&<FormModal title="Edit workspace" onClose={()=>setEdit(false)} onSubmit={async form=>{
      await api.fetch('/settings',request('PATCH',{name:value(form,'name'),timezone:value(form,'timezone')}));
      await query.invalidateQueries({queryKey:[account.session.user.id,'workspaces']});setEdit(false);
    }}><Field label="Workspace name"><input name="name" defaultValue={api.w.name} required/></Field>
      <Field label="Timezone"><input name="timezone" defaultValue={api.w.timezone} required/></Field></FormModal>}
    {invite&&<FormModal title="Invite member" sub="Create a one-use invite link for this address." submit="Create invitation" onClose={()=>setInvite(false)} onSubmit={async form=>{
      const result=await api.fetch<{token:string}>('/invitations',request('POST',{email:value(form,'email'),role:value(form,'role')}));
      setInvitation(window.location.origin+'/?invite='+result.token);await api.refresh();setInvite(false);
    }}><Field label="Email"><input name="email" type="email" required/></Field>
      <Field label="Role"><select name="role" defaultValue="representative"><Options items={['manager','representative']}/></select></Field></FormModal>}
    {invitation&&<Modal title="Invitation link" onClose={()=>setInvitation('')} footer={<Btn onClick={()=>void action.run(async()=>{await navigator.clipboard.writeText(invitation);setInvitation('');})}>Copy link</Btn>}>
      <Failure error={action.error}/><Field label="Share with the invited member"><input value={invitation} readOnly/></Field></Modal>}
    {member&&<FormModal title="Manage membership" sub={member.name} onClose={()=>setMember(null)} onSubmit={async form=>{
      const role=value(form,'role') as Role|'remove';
      await api.fetch('/members/'+member.id,request(role==='remove'?'DELETE':'PATCH',role==='remove'?undefined:{role}));
      await api.refresh();setMember(null);
    }}><Field label="Workspace role"><select name="role" defaultValue={member.role}><Options items={roles}/><option value="remove">Remove access</option></select></Field></FormModal>}
  </>;
}
