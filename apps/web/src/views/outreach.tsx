import { useEffect,useRef,useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileText,Sparkles } from 'lucide-react';
import { Link } from 'react-router-dom';
import { channels,purposes,tones,type Draft,type GoogleIntegration,type GoogleJobStatus,type Job,type LeadDetail } from '@leadforge/shared';
import { knowledgeHref,knowledgeLabel,RequestError,request,useData,useWorkspaceApi } from '../client';
import { Badge,Btn,Empty,Failure,Field,FormModal,Loading,Modal,Options,Status,dateLabel,download,useAction,useRetryWait,value } from '../ui';

export function JobProgress({id,onComplete,onRetry}:{id:string;onComplete:(job:Job)=>void|Promise<void>;onRetry:(id:string)=>void}){
  const api=useWorkspaceApi();
  const action=useAction();
  const done=useRef('');
  const latest=useRef(onComplete);
  latest.current=onComplete;
  const query=useQuery({
    queryKey:[...api.keys,'job',id],queryFn:()=>api.fetch<Job>('/jobs/'+id),
    refetchInterval:query=>['failed','complete'].includes(query.state.data?.state||'')?false:700,
  });
  const retryAt=query.data?.retry_at?Date.parse(query.data.retry_at):undefined;
  const waiting=useRetryWait(retryAt);
  useEffect(()=>{
    if(query.data?.state==='complete'&&done.current!==id){
      done.current=id;void latest.current(query.data);
    }
  },[id,query.data]);
  if(query.error)return <Failure error={query.error}/>;
  if(query.data?.state==='failed')return <div className="job-status">
    <Failure error={new Error(query.data.error||'The job failed.')}/><Failure error={action.error}/>
    {waiting&&retryAt&&<small role="status">Retry available at {new Date(retryAt).toLocaleTimeString()}.</small>}
    <Btn disabled={action.busy||waiting} onClick={()=>void action.run(async()=>{
      const item=await api.fetch<{id:string}>('/jobs/'+id+'/retry',request('POST',{}));onRetry(item.id);
    })}>Retry AI job</Btn>
  </div>;
  if(query.data?.state==='queued'&&retryAt) return <div className="notice" role="status">
    Retry scheduled for {new Date(retryAt).toLocaleTimeString()}. {query.data.error}
  </div>;
  return <div className="notice" role="status">{query.data?.state==='running'?'AI job running…':query.data?.state==='complete'?'AI job complete.':'AI job queued…'}</div>;
}
export function Drafts({lead}:{lead:LeadDetail}){
  const api=useWorkspaceApi();
  const [generation,setGeneration]=useState(false);
  const [manual,setManual]=useState(false);
  const [job,setJob]=useState('');
  const [editor,setEditor]=useState('');
  const [source,setSource]=useState('');
  return <>
    <section className="panel section">
      <div className="section-head"><div><h2>Outreach and proposals</h2><p className="muted">Drafts, approvals and delivery history</p></div>
        <div className="actions"><Btn onClick={()=>setManual(true)}>Write draft</Btn><Btn primary disabled={!!job||lead.status==='Archived'} onClick={()=>setGeneration(true)}><Sparkles size={16}/>Generate draft</Btn></div>
      </div>
      {job&&<JobProgress id={job} onRetry={setJob} onComplete={async current=>{await api.refresh();setJob('');if(current.result)setEditor(current.result.id);}}/>}
      {lead.drafts.length?lead.drafts.map(draft=><button className="draft-row" key={draft.id} onClick={()=>setEditor(draft.id)}>
        <span className="mark tone-0"><FileText size={19}/></span><span><b>{draft.subject}</b><small className="block muted">Version {draft.version} · {draft.purpose} · {draft.provider}</small></span>
        <Status value={draft.delivered_at?'Simulated':draft.approved_at?'Approved':'Draft'}/>
      </button>):<Empty>No drafts yet. Generate one from confirmed lead facts or write it manually.</Empty>}
    </section>
    {(generation||manual)&&<FormModal title={manual?'Write outreach draft':'Generate outreach draft'} sub={lead.company}
      submit={manual?'Save draft':'Generate draft'} onClose={()=>{setGeneration(false);setManual(false);}} onSubmit={async form=>{
        const choices={purpose:value(form,'purpose'),tone:value(form,'tone'),channel:value(form,'channel')};
        if(manual){
          const item=await api.fetch<{id:string}>('/leads/'+lead.id+'/drafts',request('POST',{...choices,subject:value(form,'subject'),body:value(form,'body')}));
          await api.refresh();setManual(false);setEditor(item.id);
        }else{
          const item=await api.fetch<{id:string}>('/ai/drafts',request('POST',{leadId:lead.id,...choices},crypto.randomUUID()));
          setGeneration(false);setJob(item.id);
        }
      }}>
      <div className="form-grid three">
        <Field label="Purpose"><select name="purpose"><Options items={purposes}/></select></Field>
        <Field label="Tone"><select name="tone"><Options items={tones}/></select></Field>
        <Field label="Channel"><select name="channel"><Options items={channels}/></select></Field>
      </div>
      {manual&&<><Field label="Subject"><input name="subject" required maxLength={250}/></Field><Field label="Message"><textarea name="body" rows={7} required/></Field></>}
    </FormModal>}
    {editor&&!source&&<DraftEditor key={editor} id={editor} lead={lead} onClose={()=>setEditor('')} onVersion={setEditor} onSource={setSource}/>}
    {source&&<Modal title={source===lead.brief_ref?'Project brief':lead.activities.find(item=>item.source_ref===source||item.id===source)?.title||'Source'} onClose={()=>setSource('')}>
      <p className="preserve">{source===lead.brief_ref?lead.brief:lead.activities.find(item=>item.source_ref===source||item.id===source)?.body||'This source is unavailable.'}</p>
    </Modal>}
  </>;
}
function DraftEditor({id,lead,onClose,onVersion,onSource}:{id:string;lead:LeadDetail;onClose:()=>void;onVersion:(id:string)=>void;onSource:(source:string)=>void}){
  const query=useData<Draft>('/drafts/'+id);
  if(!query.data)return <Modal title="Outreach draft" onClose={onClose}>{query.isPending?<Loading/>:<Failure error={query.error}/>}</Modal>;
  return <DraftForm draft={query.data} lead={lead} onClose={onClose} onVersion={onVersion} onSource={onSource}/>;
}
function DraftForm({draft,lead,onClose,onVersion,onSource}:{draft:Draft;lead:LeadDetail;onClose:()=>void;onVersion:(id:string)=>void;onSource:(source:string)=>void}){
  const api=useWorkspaceApi();
  const [subject,setSubject]=useState(draft.subject);
  const [body,setBody]=useState(draft.body);
  const [mode,setMode]=useState<'edit'|'approve'|'deliver'|'gmail'>('edit');
  const [review,setReview]=useState(draft);
  const [message,setMessage]=useState('');
  const action=useAction();
  const permissionAction=useAction();
  const changed=subject.trim()!==draft.subject||body.trim()!==draft.body||lead.email!==draft.recipient;
  const allowed=api.w.role!=='representative';
  const google=useData<GoogleIntegration>('/integrations/google',allowed&&draft.channel==='Email');
  const gmailAllowed=google.data?.liveOutreach&&google.data.connection?.state==='Connected'&&google.data.connection.capabilities.includes('gmail_send');
  const sendPath='/actions/'+draft.id+'/gmail-';
  const receipt=useQuery({queryKey:[...api.keys,sendPath+'status'],queryFn:()=>api.fetch<GoogleJobStatus|null>(sendPath+'status'),
    enabled:allowed&&!!google.data?.connection&&draft.channel==='Email',
    refetchInterval:query=>['Queued','Running'].includes(query.state.data?.state||'')?1500:false});
  const state=draft.delivered_at?'Simulated':draft.approved_at?'Approved':'Draft';
  const optedOut=lead.permission==='Opted out'||!!draft.suppressed_at;
  const valid=subject.trim().length>0&&body.trim().length>0;
  async function persist(){
    if(!changed)return draft;
    const next=await api.fetch<{id:string}>('/drafts/'+draft.id,request('PATCH',{subject,body}));
    await api.refresh();
    return api.fetch<Draft>('/drafts/'+next.id);
  }
  function closeReview(){
    action.clear();
    if(review.id!==draft.id)onVersion(review.id);
    else setMode('edit');
  }
  const proposal=draft.purpose==='Proposal';
  if(mode!=='edit'){
    const gmail=mode==='gmail';
    const deliver=mode==='deliver'||gmail;
    const needsPermission=deliver||(!proposal&&review.channel==='Email');
    const blocked=lead.status==='Archived'||lead.permission==='Opted out'||(needsPermission&&lead.permission!=='Permitted');
    const permissionHint=lead.status==='Archived'?'Restore the archived lead to continue.'
      :lead.permission==='Opted out'?'This contact has opted out. Outreach is blocked.'
      :deliver?'Record outreach permission before delivery.':'Record outreach permission before approving this email draft.';
    const confirmation=gmail?'Confirm and send real email':deliver?'Confirm simulated delivery':'Approve version';
    return <Modal title={gmail?'Send this email through Gmail?':deliver?'Confirm simulated delivery':'Approve this draft?'} sub={lead.company+' · Version '+review.version} onClose={closeReview}
      footer={<><Btn onClick={closeReview}>Cancel</Btn><Btn primary disabled={action.busy||permissionAction.busy||blocked} onClick={()=>void action.run(async()=>{
        await api.fetch('/actions/'+review.id+(gmail?'/gmail-deliver':deliver?'/deliver':'/approve'),request('POST',{
          recipient:review.recipient,subject:review.subject,version:review.version,confirmed:deliver||undefined,liveConfirmed:gmail||undefined}));
        await api.refresh();
        if(review.id!==draft.id)onVersion(review.id);else setMode('edit');
        setMessage(gmail?'Gmail delivery queued.':deliver?'Delivery recorded as Simulated.':'Version '+review.version+' approved.');
      })}>{action.busy?'Saving…':confirmation}</Btn></>}>
      <Failure error={action.error||permissionAction.error}/><dl className="approval-facts"><div><dt>Recipient</dt><dd>{lead.name}<small className="block muted">{review.recipient}</small></dd></div>
        <div><dt>Subject</dt><dd>{review.subject}</dd></div><div><dt>Outreach permission</dt><dd>{lead.permission}</dd></div></dl>
      {blocked&&<div className="approval-permission">
        <p>{permissionHint}</p>
        {lead.status!=='Archived'&&lead.permission==='Unknown'&&<form className="actions" onSubmit={event=>{
          event.preventDefault();
          const permission=value(new FormData(event.currentTarget),'permission');
          void permissionAction.run(async()=>{
            try{
              await api.fetch('/leads/'+lead.id,request('PATCH',{permission,expectedPermission:'Unknown'}));
            } catch(error) {
              if(error instanceof RequestError&&error.status===409)await api.refresh();
              throw error;
            }
            await api.refresh();
          });
        }}>
          <Field label="Record outreach permission"><select name="permission" defaultValue="" required>
            <option value="" disabled>Choose permission</option><Options items={['Permitted','Opted out']}/>
          </select></Field>
          <Btn type="submit" disabled={permissionAction.busy}>{permissionAction.busy?'Saving permission...':'Save permission'}</Btn>
        </form>}
      </div>}
      <details className="decision-details"><summary>Read exact message</summary><p className="preserve">{review.body}</p></details>
      <p className="muted">{gmail?'Gmail will send this approved version from '+google.data?.connection?.email+'.':
        deliver?'The delivery will appear as Simulated in the lead’s timeline.':'Approval applies only to the reviewed version. Editing an approved message creates a new draft version.'}</p>
    </Modal>;
  }
  return <Modal title={proposal?'Proposal draft':'Outreach draft'} sub={lead.company} wide onClose={onClose} footer={<>
    <Btn onClick={()=>void action.run(async()=>{await navigator.clipboard.writeText(subject+'\n\n'+body);setMessage('Copied to clipboard.');})}>Copy text</Btn>
    <Btn disabled={action.busy||!draft.latest||!changed||!valid} onClick={()=>void action.run(async()=>{const next=await persist();onVersion(next.id);})}>Save draft</Btn>
    {draft.approved_at&&!changed&&draft.latest?
      <>{proposal&&<Btn onClick={()=>download('proposal-v'+draft.version+'.txt',draft.subject+'\n\n'+draft.body,'text/plain')}>Export approved proposal</Btn>}
        {draft.channel==='Email'&&!draft.delivered_at&&!optedOut&&<Btn primary onClick={()=>{setReview(draft);setMode('deliver');}}>Simulate delivery</Btn>}
        {gmailAllowed&&receipt.isSuccess&&!receipt.data&&!optedOut&&
          <Btn onClick={()=>{setReview(draft);setMode('gmail');}}>Send with Gmail</Btn>}</>
      :<Btn primary title={!allowed?'An owner or manager must approve this version.':undefined} disabled={action.busy||!allowed||!valid||!draft.latest}
        onClick={()=>void action.run(async()=>{setReview(await persist());setMode('approve');})}>Review approval</Btn>}
  </>}>
    <Failure error={action.error}/>{message&&<div className="notice" role="status">{message}</div>}
    {receipt.data&&<div className="notice" role="status">
      <b>Gmail delivery {receipt.data.state==='Complete'?'sent':receipt.data.state.toLowerCase()}</b>
      {receipt.data.error&&<p>{receipt.data.error}</p>}
      {receipt.data.result?.messageId&&<p className="preserve">Message {receipt.data.result.messageId}</p>}
      {receipt.data.state==='Unknown'&&google.data?.connection?.state==='Connected'&&google.data.connection.capabilities.includes('gmail_read')&&
        <Btn disabled={action.busy} onClick={()=>void action.run(async()=>{
          await api.fetch(sendPath+'reconcile',request('POST',{}));
          setMessage('Gmail status check queued. See Google operation history for its result.');
          await api.refresh();
        })}>Check Gmail send status</Btn>}
    </div>}
    {optedOut&&<p className="notice">This contact has opted out. Outreach is blocked.</p>}
    <div className="draft-meta"><Status value={state}/><span>Version {draft.version}</span><span>{draft.purpose}</span><span>{draft.tone}</span><span>{draft.channel}</span></div>
    <dl className="draft-recipient"><dt>Recipient</dt><dd>{lead.name} · {draft.recipient}</dd></dl>
    <div className="form-stack">
      <Field label="Subject"><input value={subject} onChange={e=>setSubject(e.target.value)} readOnly={!draft.latest} maxLength={250}/></Field>
      <Field label="Message"><textarea value={body} onChange={e=>setBody(e.target.value)} rows={7} readOnly={!draft.latest} maxLength={30000}/></Field>
      {draft.sources.length>0&&<div><p className="muted">Sources</p><div className="actions">{draft.sources.map(source=><button className="badge source-button" key={source} onClick={()=>onSource(source)}>{source===lead.brief_ref?'Project brief':lead.activities.find(item=>item.source_ref===source||item.id===source)?.title||source}</button>)}</div></div>}
      {!!draft.knowledge_sources?.length&&<div><p className="muted">Knowledge sources</p><div className="actions">{draft.knowledge_sources.map(source=><Link key={source.documentId+':'+source.part}
        className="btn" to={knowledgeHref(source)}>{knowledgeLabel(source)}</Link>)}</div></div>}
      {draft.knowledge_sufficient===false&&<p className="muted">No supporting knowledge passages were used for this draft.</p>}
      {draft.knowledge_sufficient===true&&!draft.knowledge_sources?.length&&<p className="muted">The knowledge sources used for this version are no longer available.</p>}
      <div className="actions"><Badge tone="gray">{draft.provider}</Badge>{draft.approved_by&&<span className="muted">Approved by {draft.approved_by}</span>}
        {draft.delivered_at&&<span className="muted">Simulated {dateLabel(draft.delivered_at)}</span>}</div>
    </div>
  </Modal>;
}
