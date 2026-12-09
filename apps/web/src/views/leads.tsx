import { useState,useRef } from 'react';
import { ArrowDownToLine,ExternalLink,FileText,Sparkles } from 'lucide-react';
import { Link,useLocation,useNavigate,useParams,useSearchParams } from 'react-router-dom';
import { calculateScore,priorities,priority,statuses,type ImportPreview,type Lead,type LeadDetail,type Member,type Proposed } from '@leadforge/shared';
import { request,useData,useWorkspace,useWorkspaceApi } from '../client';
import { Badge,Btn,Empty,Failure,Field,FormModal,Heading,Loading,Mark,Modal,Options,OutreachPermissionField,Status,activityTimeLabel,dateLabel,money,useAction,value } from '../ui';
import { Drafts,JobProgress } from './outreach';
import { TaskEditor } from './workspace';

export function LeadEditor({lead,onClose}:{lead?:Lead;onClose:()=>void}){
  const api=useWorkspaceApi();
  const members=useData<Member[]>('/members',api.w.role!=='representative');
  const navigate=useNavigate();
  const [archive,setArchive]=useState(false);
  const [importOpen,setImportOpen]=useState(false);
  const submitted=useAction();
  if(importOpen)return <ImportDialog onClose={()=>setImportOpen(false)} onImported={ids=>{onClose();navigate('/leads',{state:{imported:ids}});}}/>;
  if(archive&&lead)return <Modal title="Archive this lead?" sub={lead.company} onClose={()=>setArchive(false)} footer={<><Btn onClick={()=>setArchive(false)}>Cancel</Btn><Btn primary disabled={submitted.busy} onClick={()=>void submitted.run(async()=>{
    await api.fetch('/leads/'+lead.id,request('DELETE'));await api.refresh();onClose();navigate('/leads');
  })}>Archive lead</Btn></>}><Failure error={submitted.error}/><p>The lead and linked history remain available through the Archived filter.</p></Modal>;
  return <FormModal title={lead?'Edit lead':'Add lead'} submit={lead?'Save changes':'Create lead'} onClose={onClose} onSubmit={async form=>{
    const common={name:value(form,'name'),email:value(form,'email'),brief:value(form,'brief'),permission:value(form,'permission'),owner:value(form,'owner')||undefined};
    const data=lead?{...common,title:value(form,'title')||null,status:value(form,'status'),service:value(form,'service')||null,
      budget:value(form,'budget')?Number(value(form,'budget')):null,currency:value(form,'currency')||null,timeline:value(form,'timeline')||null,
      requirements:value(form,'requirements')||(lead.confirmed.requirements?null:undefined),
      objections:value(form,'objections')||(lead.confirmed.objections?null:undefined)}
      :{...common,company:value(form,'company'),title:value(form,'title')||undefined};
    const item=await api.fetch<{id:string}>('/leads'+(lead?'/'+lead.id:''),request(lead?'PATCH':'POST',data));
    await api.refresh();onClose();if(!lead)navigate('/leads/'+item.id);
  }}>
    {!lead&&<div><Btn onClick={()=>setImportOpen(true)}><ArrowDownToLine size={16}/>Import CSV</Btn></div>}
    <div className="form-grid">
      <Field label="Contact name"><input name="name" required maxLength={250} defaultValue={lead?.name}/></Field>
      <Field label="Company"><input name="company" required maxLength={250} defaultValue={lead?.company} readOnly={!!lead}/></Field>
      <Field label="Email"><input type="email" name="email" required defaultValue={lead?.email}/></Field>
      <Field label="Title"><input name="title" maxLength={250} defaultValue={lead?.title||''}/></Field>
      <OutreachPermissionField permission={lead?.permission}/>
      {api.w.role!=='representative'&&<Field label="Owner"><select name="owner" defaultValue={lead?.owner_id||''}>
        <option value="">Myself</option>{members.data?.map(member=><option key={member.id} value={member.id}>{member.name}</option>)}</select></Field>}
      {lead&&<>
        <Field label="Status"><select name="status" defaultValue={lead.status}><Options items={statuses}/></select></Field>
        <Field label="Requested service"><input name="service" defaultValue={lead.confirmed.service||''}/></Field>
        <Field label="Budget"><input name="budget" type="number" min={0} step=".01" defaultValue={lead.confirmed.budget??''}/></Field>
        <Field label="Currency"><input name="currency" maxLength={3} pattern="[A-Z]{3}" defaultValue={lead.confirmed.currency||''}/></Field>
        <Field label="Timeline"><input name="timeline" maxLength={500} defaultValue={lead.confirmed.timeline||''}/></Field>
      </>}
    </div>
    {lead&&<div className="form-grid">
      <Field label="Requirements"><textarea name="requirements" rows={2} maxLength={500} defaultValue={lead.confirmed.requirements||''}/></Field>
      <Field label="Objections"><textarea name="objections" rows={2} maxLength={500} defaultValue={lead.confirmed.objections||''}/></Field>
    </div>}
    <Field label="Project brief"><textarea name="brief" rows={4} defaultValue={lead?.brief} maxLength={30000}/></Field>
    {lead&&lead.status!=='Archived'&&<button type="button" className="text-button danger-link" onClick={()=>setArchive(true)}>Archive lead</button>}
  </FormModal>;
}

export function ImportDialog({onClose,onImported}:{onClose:()=>void;onImported:(created:string[])=>void}){
  const api=useWorkspaceApi();
  const [csv,setCsv]=useState('');
  const [usingSample,setUsingSample]=useState(false);
  const [preview,setPreview]=useState<ImportPreview|null>(null);
  const key=useRef(crypto.randomUUID());
  const action=useAction();
  function change(next:string,sample=false){
    setCsv(next);setUsingSample(sample);key.current=crypto.randomUUID();action.clear();
  }
  const existingSample=usingSample&&!preview?.ready&&preview?.rows.some(row=>row.company==='Meridian Studio'&&row.status==='Duplicate');
  function inspect(){void action.run(async()=>setPreview(await api.fetch<ImportPreview>('/leads/import',request('POST',{mode:'preview',csv}))));}
  function commit(){void action.run(async()=>{
    const result=await api.fetch<{created:string[]}>('/leads/import',request('POST',{mode:'commit',csv},key.current));
    await api.refresh();onImported(result.created);
  });}
  return <Modal title={preview?'Review CSV import':'Import leads from CSV'} sub={preview?'Ready rows will create new leads. Other rows will be skipped.':'Preview duplicate and invalid rows before importing.'}
    onClose={onClose} wide={!!preview} footer={preview?<><Btn onClick={()=>{setPreview(null);action.clear();}}>Back</Btn>
      <Btn primary disabled={action.busy||!preview.ready} onClick={commit}>{action.busy?'Importing…':'Import '+preview.ready+' '+(preview.ready===1?'lead':'leads')}</Btn></>:<>
      <Btn onClick={onClose}>Cancel</Btn><Btn primary disabled={action.busy||!csv.trim()} onClick={inspect}>{action.busy?'Checking…':'Preview rows'}</Btn></>}>
    <Failure error={action.error}/>
    {existingSample&&<div className="notice" role="status">
      Meridian Studio already exists in this workspace. <Link to="/leads?q=Meridian+Studio" onClick={onClose}>Find Meridian Studio</Link>
    </div>}
    {preview?<><div className="actions import-counts"><Badge tone="green">{preview.ready} ready</Badge><Badge tone="gold">{preview.duplicate} duplicate</Badge><Badge tone="red">{preview.invalid} invalid</Badge></div>
      <div className="table-scroll"><table className="import-table"><thead><tr><th>Row</th><th>Contact</th><th>Company</th><th>Result</th></tr></thead><tbody>
        {preview.rows.map(row=><tr key={row.row}><td>{row.row}</td><td>{row.name||'—'}</td><td>{row.company||'—'}</td><td><Status value={row.status}/>{row.reason&&<small className="row-reason">{row.reason}</small>}</td></tr>)}
      </tbody></table></div></>:<div className="form-stack">
      <Field label="Choose a CSV file"><input type="file" accept=".csv,text/csv" onChange={e=>{const file=e.target.files?.[0];if(file)void action.run(async()=>{if(file.size>500000)throw new Error('Choose a CSV file under 500 KB.');change(await file.text());});}}/></Field>
      <Field label="Or paste CSV"><textarea rows={6} value={csv} onChange={e=>change(e.target.value)} placeholder="name,company,email,brief"/></Field>
      <div><Btn disabled={action.busy} onClick={()=>void action.run(async()=>{
        const response=await fetch('/lead-import.csv');if(!response.ok)throw new Error('The sample CSV is unavailable.');change(await response.text(),true);
      })}>Use sample CSV</Btn></div>
      <p className="muted">Required columns are name, company and email.</p>
    </div>}
  </Modal>;
}

export function LeadList(){
  const [params,setParams]=useSearchParams();
  const [cursor,setCursor]=useState('');
  const [creating,setCreating]=useState(false);
  const [importing,setImporting]=useState(false);
  const location=useLocation();
  const navigate=useNavigate();
  const imported=(location.state as {imported?:string[]}|null)?.imported;
  const query=new URLSearchParams(params);
  if(cursor)query.set('cursor',cursor);
  const leads=useData<{items:Lead[];nextCursor:string|null}>('/leads?'+query);
  const members=useData<Member[]>('/members');
  function change(key:string,next:string){setCursor('');setParams(old=>{const copy=new URLSearchParams(old);if(next)copy.set(key,next);else copy.delete(key);return copy;},{replace:true});}
  return <>
    <Heading title="Leads" sub="Manage prospects and review their qualification." actions={<>
      <Btn onClick={()=>setImporting(true)}><ArrowDownToLine size={16}/>Import CSV</Btn><Btn primary onClick={()=>setCreating(true)}>Add lead</Btn>
    </>}/>
    {imported&&<div className="notice" role="status">{imported.length} {imported.length===1?'lead':'leads'} imported. {imported.length===1&&<Link to={'/leads/'+imported[0]}>Open imported lead</Link>}</div>}
    <div className="filters">
      <input aria-label="Search leads" placeholder="Search leads..." value={params.get('q')||''} onChange={e=>change('q',e.target.value)}/>
      <select aria-label="Lead status" value={params.get('status')||''} onChange={e=>change('status',e.target.value)}><option value="">All statuses</option><Options items={statuses}/></select>
      <select aria-label="Lead owner" value={params.get('owner')||''} onChange={e=>change('owner',e.target.value)}><option value="">All owners</option>
        {members.data?.map(member=><option key={member.id} value={member.id}>{member.name}</option>)}</select>
      <select aria-label="Lead priority" value={params.get('priority')||''} onChange={e=>change('priority',e.target.value)}><option value="">All priorities</option><Options items={priorities}/></select>
      <select aria-label="Sort leads" value={params.get('sort')||''} onChange={e=>change('sort',e.target.value)}><option value="">Newest first</option><option value="score">Highest score</option><option value="name">Company name</option></select>
    </div>
    <Failure error={leads.error}/>{leads.isPending&&<Loading/>}
    {leads.data&&<div className="panel table-scroll">
      {leads.data.items.length?<table><thead><tr><th>Company</th><th>Contact</th><th>Owner</th><th>Status</th><th>Score</th><th>Source</th></tr></thead><tbody>
        {leads.data.items.map(lead=><tr key={lead.id}><td><Link className="cell-link" to={'/leads/'+lead.id}><Mark name={lead.company}/><b>{lead.company}</b></Link></td>
          <td>{lead.name}<small className="block muted">{lead.email}</small></td><td>{lead.owner}</td><td><Status value={lead.status}/></td>
          <td>{lead.score===null?<span className="muted">Unscored</span>:<Badge tone={priority(lead.score)==='High'?'green':'purple'}>{lead.score}</Badge>}</td><td>{lead.source}</td></tr>)}
      </tbody></table>:<Empty>No leads match these filters.</Empty>}
    </div>}
    {leads.data&&(cursor||leads.data.nextCursor)&&<div className="actions pagination">{cursor&&<Btn onClick={()=>setCursor('')}>First page</Btn>}
      {leads.data.nextCursor&&<Btn onClick={()=>setCursor(leads.data!.nextCursor!)}>Next page</Btn>}</div>}
    {creating&&<LeadEditor onClose={()=>setCreating(false)}/>}
    {importing&&<ImportDialog onClose={()=>setImporting(false)} onImported={ids=>{setImporting(false);setCursor('');navigate('/leads',{replace:true,state:{imported:ids}});}}/>}
  </>;
}
const labels:Record<keyof Proposed,string>={service:'Requested service',industry:'Industry',budget:'Budget',budgetMax:'Maximum budget',currency:'Currency',timeline:'Timeline',intent:'Intent',fit:'Fit',missing:'Open question',nextAction:'Recommended next action'};
const confirmedLabels:Record<string,string>={...labels,requirements:'Requirements',objections:'Objections'};
const tabNames=['Qualification','Activity','Details','Drafts'] as const;
export function LeadProfile(){
  const {timezone}=useWorkspace();
  const {id}=useParams();
  const [params,setParams]=useSearchParams();
  const tab=tabNames.find(tab=>tab.toLowerCase()===params.get('tab'))||'Qualification';
  const query=useData<LeadDetail>('/leads/'+id);
  const [editing,setEditing]=useState(false);
  const [converting,setConverting]=useState(false);
  const [task,setTask]=useState(false);
  const lead=query.data;
  if(!lead)return query.error?<Failure error={query.error}/>:<Loading/>;
  const needsQualification=!lead.deal_id&&lead.status!=='Qualified';
  return <>
    <div className="lead-heading">
      <div className="lead-identity"><Mark name={lead.company} size="large"/><div><h1>{lead.company}</h1><p>{lead.name}{lead.title?' · '+lead.title:''}</p></div></div>
      <div className="actions"><Btn onClick={()=>setEditing(true)}>Edit lead</Btn>
        {lead.deal_id?<Link className="btn primary" to={'/pipeline?deal='+lead.deal_id}>Open deal</Link>
          :<Btn primary disabled={needsQualification} aria-describedby={needsQualification?'qualification-needed':undefined} onClick={()=>setConverting(true)}>Convert to deal</Btn>}</div>
    </div>
    <div className="lead-meta"><Status value={lead.status}/>{lead.permission==='Opted out'&&<Badge tone="red">Outreach opted out</Badge>}
      <span>{lead.owner} <span aria-hidden>·</span> {lead.source}</span></div>
    {needsQualification&&<p id="qualification-needed" className="muted qualification-needed">Only qualified leads can be converted. Save a qualification review to continue.</p>}
    <nav className="tabs" aria-label="Lead profile">{tabNames.map(item=><button className={tab===item?'selected':''} aria-current={tab===item?'page':undefined} key={item}
      onClick={()=>setParams(item==='Qualification'?{}:{tab:item.toLowerCase()})}>{item}</button>)}</nav>
    {tab==='Qualification'&&<QualificationView key={lead.id} lead={lead}/>}
    {tab==='Activity'&&<section className="panel section"><div className="section-head"><h2>Activity timeline</h2><Btn onClick={()=>setTask(true)}>Add follow-up</Btn></div>
      {lead.activities.length?lead.activities.map(item=><article key={item.id} className="activity"><Badge tone="gray">{item.direction||item.source}</Badge><h3>{item.title}</h3>
        <p className="muted">{activityTimeLabel(item,timezone)}{item.actor?' · '+item.actor:''}</p><p className="preserve">{item.body}</p></article>):<Empty>No activity recorded.</Empty>}</section>}
    {tab==='Details'&&<section className="panel section"><div className="section-head"><h2>Confirmed CRM fields</h2><Btn onClick={()=>setTask(true)}>Add follow-up</Btn></div>
      <dl className="facts"><div><dt>Email</dt><dd>{lead.email}</dd></div><div><dt>Outreach permission</dt><dd><Status value={lead.permission}/></dd></div>
        {Object.entries(lead.confirmed).map(([key,item])=><div key={key}><dt>{confirmedLabels[key]||key}</dt><dd>{item??'Unknown'}</dd></div>)}</dl>
      <h3>Project brief</h3><p className="preserve">{lead.brief||'No brief recorded.'}</p>
      <h3>Follow-ups</h3>{lead.tasks.length?lead.tasks.map(item=><Link className="followup-row" to={'/tasks?task='+item.id} key={item.id}>{item.title} <Badge tone={item.completed_on?'green':'gray'}>{item.completed_on?'Completed':dateLabel(item.due)}</Badge></Link>):<p className="muted">No linked tasks.</p>}</section>}
    {tab==='Drafts'&&<Drafts key={lead.id} lead={lead}/>}
    {editing&&<LeadEditor lead={lead} onClose={()=>setEditing(false)}/>}
    {converting&&<ConvertLead lead={lead} onClose={()=>setConverting(false)}/>}
    {task&&<TaskEditor link={{leadId:lead.id}} onClose={()=>setTask(false)}/>}
  </>;
}
function QualificationView({lead}:{lead:LeadDetail}){
  const api=useWorkspaceApi();
  const [review,setReview]=useState(false);
  const [override,setOverride]=useState(false);
  const [job,setJob]=useState('');
  const [source,setSource]=useState<string|null>(null);
  const action=useAction();
  const q=lead.qualification;
  const score=q?calculateScore(q.result.values,q.result.evidence):null;
  const visibleScore=lead.score||0;
  const proposed=q?.result.proposed;
  const sourceActivity=lead.activities.find(item=>item.source_ref===source||item.id===source);
  function run(){void action.run(async()=>{
    const queued=await api.fetch<{id:string}>('/ai/qualify',request('POST',{leadId:lead.id},crypto.randomUUID()));setJob(queued.id);
  });}
  return <>
    <Failure error={action.error}/>
    {job&&<JobProgress id={job} onComplete={async()=>{await api.refresh();setJob('');}} onRetry={setJob}/>}
    <div className="qualification-grid">
      <section className="panel score-panel">
        <div className="section-head"><h2>Qualification score</h2>{score?<Status value={q?.override_score!==null?'Override':score.coverage===5?'Calculated':'Provisional'}/>:<Badge tone="gray">Unscored</Badge>}</div>
        {score&&q?<><div className="score-summary">
          <div className="score-ring" style={{background:'conic-gradient(#8254d7 '+visibleScore+'%,#e8e5ef 0)'}}><div><strong>{visibleScore}</strong><small>/ 100</small></div></div>
          <div><h3>{priority(visibleScore)} priority</h3><p>{score.coverage} of 5 factors have evidence</p><small>Scoring policy v{q.result.policy}</small></div>
        </div>
          <div className="table-scroll"><table className="score-table"><thead><tr><th>Factor</th><th>Weight</th><th>Value</th><th>Points</th></tr></thead><tbody>
          {score.breakdown.map((factor,index)=><tr key={factor.name}><td>{q.result.evidence[index]?<button type="button" className="factor-link" onClick={()=>setSource(q.result.evidence[index]!.source)}>{factor.name}<ExternalLink size={11}/></button>:<span title="Neutral value used because evidence is missing">{factor.name}<small className="block muted">Neutral · no evidence</small></span>}</td>
            <td>{factor.weight}%</td><td><span className="factor-value"><span className="factor-bar"><span style={{width:factor.value+'%'}}/></span>{factor.value}</span></td><td>{factor.points.toFixed(2)}</td></tr>)}
          </tbody></table></div>
          <div className="section-head score-footer"><b>Weighted total&nbsp; {score.total.toFixed(2)} / 100</b><Btn onClick={()=>setOverride(true)}>Override score</Btn></div>
          {q.override_reason&&<p className="muted override-note">Override reason · {q.override_reason}</p>}
        </>:<Empty>Run qualification to calculate the score and review source evidence.</Empty>}
      </section>
      <section className="panel evidence-panel">
        <div className="section-head"><h2>Qualification evidence</h2>{q&&<Status value={q.reviewed_at?'Reviewed':'Needs review'}/>}</div>
        <dl className="facts">
          <div><dt>Requested service</dt><dd>{proposed?.service||'Unknown'}</dd></div>
          <div><dt>Budget</dt><dd>{proposed?.budget!=null?proposed.currency?money(proposed.budget,proposed.currency)+' '+proposed.currency:proposed.budget+' · Confirm currency':'Unknown'}</dd></div>
          <div><dt>Timeline</dt><dd>{proposed?.timeline||'Unknown'}</dd></div>
          <div><dt>Open question</dt><dd>{proposed?.missing||'None recorded'}</dd></div>
        </dl>
        {lead.brief&&<blockquote className="source-quote"><small>Source · Project brief</small><p>“{lead.brief}”</p></blockquote>}
        {q&&<p className="muted provider-label">{q.result.provider}{q.reviewer?' · Reviewed by '+q.reviewer:''}</p>}
        <div className="actions">
          {q&&!q.reviewed_at&&<Btn primary onClick={()=>setReview(true)}>Review extracted fields</Btn>}
          <Btn primary={!q} disabled={!!job||action.busy||lead.status==='Archived'} onClick={run}><Sparkles size={16}/>{q?'Run qualification again':'Qualify lead'}</Btn>
        </div>
        {q?.decisions&&<details className="decision-details"><summary>Review decisions</summary>
          <ul>{Object.entries(q.decisions).map(([field,decision])=><li key={field}>{labels[field as keyof Proposed]} · {decision==='accept'?'Accepted':'Rejected'}</li>)}</ul></details>}
      </section>
    </div>
    {review&&q&&<FormModal title="Review extracted fields" sub={q.result.provider} submit="Save review" onClose={()=>setReview(false)} wide onSubmit={async form=>{
      const decisions=Object.fromEntries(Object.keys(labels).flatMap(key=>{const decision=value(form,key);return decision?[[key,decision]]:[];}));
      await api.fetch('/leads/'+lead.id+'/review',request('POST',{qualificationId:q.id,decisions,status:value(form,'status')}));await api.refresh();setReview(false);
    }}>
      <p className="muted">Accept the fields you want to save to the confirmed CRM record.</p>
      {Object.entries(q.result.proposed).filter(([,item])=>item!==null).map(([key,item])=><div className="review-row" key={key}>
        <span><b>{labels[key as keyof Proposed]}</b><small className="block muted">{String(item)}</small></span>
        <select aria-label={'Decision for '+labels[key as keyof Proposed]} name={key} defaultValue={['missing','nextAction'].includes(key)?'':'accept'}>
          <option value="">Leave unchanged</option><option value="accept">Accept</option><option value="reject">Reject</option>
        </select></div>)}
      <Field label="Qualification status"><select name="status" defaultValue="Qualified"><Options items={['Qualified','Disqualified','New']}/></select></Field>
    </FormModal>}
    {override&&q&&<FormModal title="Override score" submit="Save override" onClose={()=>setOverride(false)} onSubmit={async form=>{
      await api.fetch('/leads/'+lead.id+'/override',request('POST',{qualificationId:q.id,score:Number(value(form,'score')),reason:value(form,'reason')}));await api.refresh();setOverride(false);
    }}><Field label="Score (0–100)"><input name="score" type="number" min={0} max={100} defaultValue={visibleScore} required/></Field>
      <Field label="Reason"><textarea name="reason" required maxLength={250} rows={3}/></Field></FormModal>}
    {source&&<Modal title={sourceActivity?.title||(source===lead.brief_ref?'Project brief':'Evidence source')} sub={sourceActivity?dateLabel(sourceActivity.date)+' · '+sourceActivity.source:undefined} onClose={()=>setSource(null)}>
      <p className="preserve">{sourceActivity?.body||(source===lead.brief_ref?lead.brief:q?.result.evidence.find(item=>item?.source===source)?.excerpt)||'Source unavailable.'}</p>
    </Modal>}
  </>;
}
export function ConvertLead({lead,onClose}:{lead:Lead;onClose:()=>void}){
  const api=useWorkspaceApi();
  const navigate=useNavigate();
  const key=useRef(crypto.randomUUID());
  return <FormModal title="Convert to deal" sub={lead.company+' · '+lead.owner} submit="Create deal" onClose={onClose} onSubmit={async form=>{
    const item=await api.fetch<{id:string}>('/leads/'+lead.id+'/convert',request('POST',{title:value(form,'title'),amount:Number(value(form,'amount')),currency:value(form,'currency'),expectedClose:value(form,'close')||null},key.current));
    await api.refresh();onClose();navigate('/pipeline?deal='+item.id);
  }}><Field label="Deal title"><input name="title" defaultValue={lead.confirmed.service||lead.company+' opportunity'} required/></Field>
    <div className="form-grid"><Field label="Deal value"><input name="amount" type="number" min={0} step=".01" defaultValue={lead.confirmed.budget??''} required/></Field>
      <Field label="Currency"><input name="currency" maxLength={3} pattern="[A-Z]{3}" defaultValue={lead.confirmed.currency||(lead.confirmed.budget!=null?'':'USD')} required/></Field></div>
    <Field label="Expected close"><input name="close" type="date"/></Field><p className="muted"><FileText size={15}/> The deal starts in Qualified and links to this lead.</p>
  </FormModal>;
}
