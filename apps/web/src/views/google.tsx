import { useEffect,useState } from 'react';
import { Mail } from 'lucide-react';
import { Link } from 'react-router-dom';
import { googleCapabilities,meetingDetails,meetingRecordTypes,type Deal,type GmailThread,type GoogleCapability,
  type GoogleIntegration,type GoogleMeeting,type Lead,type Task } from '@leadforge/shared';
import { request,useAccount,useData,useWorkspaceApi } from '../client';
import { Badge,Btn,Empty,Failure,Field,FormModal,Loading,Modal,Status,useAction,value } from '../ui';

const capabilityLabels:Record<GoogleCapability,string>={gmail_read:'Import labeled Gmail conversations',
  gmail_send:'Send approved drafts through Gmail',calendar:'Manage meetings on the account’s primary calendar'};
const operationLabels={sync:'Gmail synchronization',send:'Gmail delivery',meeting:'Calendar operation',revoke:'Account revocation',reconcile:'Gmail delivery check'};
const integrationPath='/integrations/google';
const timestamp=(date:string,zone:string)=>new Date(date).toLocaleString(undefined,{timeZone:zone});

export function GoogleIntegrations() {
  const api=useWorkspaceApi();
  const {hostedDemo}=useAccount();
  const [callback,setCallback]=useState(true);
  const [connect,setConnect]=useState(false);
  const [disconnect,setDisconnect]=useState(false);
  const state=useData<GoogleIntegration>(integrationPath);
  const action=useAction();
  const owner=api.w.role==='owner';
  const info=state.data;
  const account=info?.connection;
  const active=account?.state==='Connected';
  const gmail=active&&account.capabilities.includes('gmail_read');
  const calendar=active&&account.capabilities.includes('calendar');
  useEffect(()=>{
    if(!callback) return;
    const params=new URLSearchParams(location.hash.slice(1));
    const nonce=params.get('googleState');
    if(!nonce) return;
    history.replaceState(history.state,'',location.pathname+location.search);
    setCallback(false);
    void action.run(async()=>{
      const result=await api.fetch<{connected:boolean;error?:string}>(integrationPath+'/finish',request('POST',{
        state:nonce,code:params.get('googleCode')||undefined,denied:params.has('googleDenied')||undefined,
      }));
      await api.refresh();
      if(!result.connected) throw new Error(result.error||'Google could not connect.');
    });
  },[action,api,callback]);
  const pending=info?.history.some(job=>job.state==='Queued'||job.state==='Running');
  const refetch=state.refetch;
  useEffect(()=>{
    if(!pending) return;
    const timer=window.setInterval(()=>void refetch(),2000);
    return ()=>window.clearInterval(timer);
  },[pending,refetch]);
  const perform=(path:string,method='POST',body:object={})=>action.run(async()=>{
    await api.fetch(integrationPath+path,request(method,body));
    setDisconnect(false);
    await api.refresh();
  });
  return <>
    <section className="panel section" id="google-integrations">
      <div className="section-head"><h2>Google integrations</h2><Btn onClick={()=>void state.refetch()}>Refresh Google status</Btn></div>
      <Failure error={state.error||action.error}/>{state.isPending&&<Loading/>}
      {info&&<>
        <div className="integration-row"><span>Google account{account&&<small className="block muted">{account.email}</small>}</span>
          <Badge tone={active?'green':'gray'}>{account?.state||'Disconnected'}</Badge></div>
        <div className="integration-row"><span>Outreach delivery</span><Badge tone="green">Simulated by default</Badge>
          {info.liveOutreach&&active&&account.capabilities.includes('gmail_send')&&<Badge>Live Gmail available</Badge>}</div>
        {!info.configured&&<p className="muted">{hostedDemo?'Google connections are disabled for the demo.':'Configure the Google OAuth client and encryption key to connect an account.'}</p>}
        {account?.error&&<p role="status">{account.error}</p>}
        {active&&<div className="integration-row"><span>{account.capabilities.map(capability=>capabilityLabels[capability]).join(' · ')}</span></div>}
        {gmail&&<div className="integration-row"><span>Gmail label <b>{info.label}</b><small className="block muted">
          {account.last_sync_at?'Last sync '+timestamp(account.last_sync_at,api.w.timezone):'Waiting for the first sync'}</small></span>
          <div className="actions"><Link className="btn" to="/inbox">Open Gmail inbox</Link>
            {owner&&<Btn disabled={action.busy} onClick={()=>void perform('/sync')}>{account.error?'Retry Gmail sync':'Sync now'}</Btn>}</div></div>}
        {owner&&gmail&&<label className="integration-row"><span>Automatically analyze linked incoming Gmail replies using the configured AI provider</span>
          <input type="checkbox" checked={account.analyze_incoming} disabled={action.busy} onChange={event=>void perform('/settings','PATCH',{analyzeIncoming:event.target.checked})}/></label>}
        {info.configured&&owner&&<div className="actions">
          {(!account||account.state==='Disconnected')&&<Btn primary onClick={()=>setConnect(true)}>Connect Google</Btn>}
          {(active||account?.state==='Reconnect required')&&<Btn disabled={action.busy} onClick={()=>setDisconnect(true)}>Disconnect Google</Btn>}
          {account?.state==='Disconnecting'&&account.error&&<Btn disabled={action.busy} onClick={()=>void perform('/disconnect')}>Retry account revocation</Btn>}
        </div>}
        {info.history.length>0&&<details className="decision-details"><summary>Google operation history</summary>
          {info.history.map(job=><article className="automation-step" key={job.id}>
            <div className="actions"><b>{operationLabels[job.kind]}</b><Status value={job.state}/></div>
            <small className="muted">{timestamp(job.created_at,api.w.timezone)} · {job.attempts} attempts
              {job.finished_at&&' · Finished '+timestamp(job.finished_at,api.w.timezone)}</small>
            {job.error&&<p>{job.error}</p>}{job.result?.imported!==undefined&&<p>{job.result.imported} messages imported</p>}
            {!!job.result?.skipped&&<p>{job.result.skipped} messages skipped because they were removed or exceeded the import limit</p>}
            {job.result?.messageId&&<small className="preserve">Gmail message {job.result.messageId}</small>}
          </article>)}
        </details>}
      </>}
    </section>
    {api.w.role!=='representative'&&(calendar||account?.capabilities.includes('calendar'))&&
      <CalendarMeetings active={!!calendar} liveInvites={!!info?.liveInvites}/>}
    {connect&&<FormModal title="Connect a Google account" submit="Continue to Google" onClose={()=>setConnect(false)} onSubmit={async form=>{
      const capabilities=form.getAll('capabilities');
      if(!capabilities.length) throw new Error('Choose at least one Google permission.');
      const {url}=await api.fetch<{url:string}>(integrationPath+'/connect',request('POST',{capabilities}));
      window.location.assign(url);
    }}>
      {googleCapabilities.map(capability=><label className="integration-row" key={capability}>
        <span>{capabilityLabels[capability]}</span><input type="checkbox" name="capabilities" value={capability}/></label>)}
    </FormModal>}
    {disconnect&&<Modal title="Disconnect Google?" onClose={()=>setDisconnect(false)} footer={<>
      <Btn onClick={()=>setDisconnect(false)}>Keep connection</Btn>
      <Btn primary disabled={action.busy} onClick={()=>void perform('/disconnect')}>Confirm disconnection</Btn></>}>
      <Failure error={action.error}/><p>LeadForge will stop Google operations and revoke access. Imported conversations and CRM history will stay in this workspace.</p>
    </Modal>}
  </>;
}

function CalendarMeetings({active,liveInvites}:{active:boolean;liveInvites:boolean}) {
  const api=useWorkspaceApi();
  const feed=useData<GoogleMeeting[]>('/google/meetings');
  const [editing,setEditing]=useState<GoogleMeeting|'new'|null>(null);
  const [change,setChange]=useState<{meeting:GoogleMeeting;mode:'cancel'|'retry'}|null>(null);
  const refetch=feed.refetch;
  const pending=feed.data?.some(item=>item.state==='Queued');
  useEffect(()=>{
    if(!pending) return;
    const timer=window.setInterval(()=>void refetch(),2000);
    return ()=>window.clearInterval(timer);
  },[pending,refetch]);
  return <section className="panel section">
    <div className="section-head"><h2>Google Calendar meetings</h2>{active&&<Btn primary onClick={()=>setEditing('new')}>Schedule meeting</Btn>}</div>
    <Failure error={feed.error}/>{feed.isPending&&<Loading/>}
    {feed.data?.length===0&&<Empty>No Google Calendar meetings scheduled.</Empty>}
    {feed.data?.map(item=><article className="automation-step" key={item.id}>
      <div className="actions"><b>{item.details.title}</b><Status value={item.state}/></div>
      <p className="muted">{timestamp(item.details.start,item.details.timeZone)} · {item.details.timeZone}</p>
      <Link to={item.target_kind==='lead'?'/leads/'+item.target_id:item.target_kind==='deal'?'/pipeline?deal='+item.target_id:'/tasks?task='+item.target_id}>Open {item.target_kind}</Link>
      {item.error&&<p>{item.error}</p>}
      {active&&<div className="actions">{item.state==='Active'&&<>
        <Btn onClick={()=>setEditing(item)}>Edit meeting</Btn><Btn onClick={()=>setChange({meeting:item,mode:'cancel'})}>Cancel meeting</Btn></>}
        {['Failed','Unknown','Blocked'].includes(item.state)&&<Btn onClick={()=>setChange({meeting:item,mode:'retry'})}>
          {item.state==='Unknown'?'Check Google event':'Retry Calendar operation'}</Btn>}</div>}
    </article>)}
    {editing&&<MeetingForm initial={editing==='new'?null:editing} liveInvites={liveInvites} onClose={()=>setEditing(null)}/>}
    {change&&<FormModal title={change.mode==='cancel'?'Cancel this Google Calendar meeting?':'Check or retry this Calendar operation?'}
      submit={change.mode==='cancel'?'Confirm cancellation':'Confirm check or retry'} onClose={()=>setChange(null)} onSubmit={async form=>{
        await api.fetch('/google/meetings/'+change.meeting.id+'/'+change.mode,request('POST',{
          version:change.meeting.version,confirmed:true,invitationsConfirmed:form.has('invite'),
        }));
        setChange(null);
        await api.refresh();
      }}>
      <p>{change.meeting.details.title}</p>
      {change.meeting.state!=='Unknown'&&(liveInvites||change.meeting.details.attendees.length>0)&&<InvitationCheck enabled={liveInvites}/>}
    </FormModal>}
  </section>;
}

function InvitationCheck({enabled}:{enabled:boolean}) {
  return enabled?<label className="integration-row"><span>I authorize Google to notify the external attendees for this change.</span>
    <input type="checkbox" name="invite"/></label>:<p className="muted">Live invitations are disabled.</p>;
}

function meetingTime(date:Date,zone:string) {
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',
    hourCycle:'h23',timeZoneName:'longOffset'}).formatToParts(date);
  const get=(type:string)=>parts.find(part=>part.type===type)?.value;
  return get('year')+'-'+get('month')+'-'+get('day')+'T'+get('hour')+':'+get('minute')+':00'+(get('timeZoneName')?.slice(3)||'Z');
}

function MeetingForm({initial,liveInvites,onClose}:{initial:GoogleMeeting|null;liveInvites:boolean;onClose:()=>void}) {
  const api=useWorkspaceApi();
  const [kind,setKind]=useState<typeof meetingRecordTypes[number]>('task');
  const [key]=useState(()=>crypto.randomUUID());
  const tasks=useData<Task[]>('/tasks',!initial&&kind==='task');
  const leads=useData<{items:Lead[]}>('/leads?limit=100',!initial&&kind==='lead');
  const deals=useData<Deal[]>('/deals',!initial&&kind==='deal');
  const targets=kind==='task'?tasks.data:kind==='deal'?deals.data:leads.data?.items.filter(lead=>lead.status!=='Archived').map(lead=>({...lead,title:lead.name+' · '+lead.company}));
  const zone=initial?.details.timeZone||api.w.timezone;
  const start=new Date(Math.ceil(Date.now()/1800000)*1800000),end=new Date(start.getTime()+1800000);
  return <FormModal title={initial?'Review meeting changes':'Confirm Google Calendar meeting'} submit={initial?'Confirm changes':'Confirm meeting'}
    onClose={onClose} onSubmit={async form=>{
      const details=meetingDetails.parse({title:value(form,'title'),description:value(form,'description'),start:value(form,'start'),end:value(form,'end'),
        timeZone:value(form,'zone'),attendees:value(form,'attendees').split(/[,\n]/).map(email=>email.trim()).filter(Boolean),
        confirmed:true,invitationsConfirmed:form.has('invite')});
      if(initial) await api.fetch('/google/meetings/'+initial.id,request('PATCH',{version:initial.version,confirmed:true,details}));
      else await api.fetch('/google/meetings',request('POST',{targetKind:kind,targetId:value(form,'target'),details},key));
      onClose();
      await api.refresh();
    }}>
    {!initial&&<>
      <Field label="Link to"><select value={kind} onChange={event=>setKind(event.target.value as typeof kind)}>
        <option value="task">Task</option><option value="lead">Lead</option><option value="deal">Deal</option></select></Field>
      <Failure error={tasks.error||leads.error||deals.error}/>
      <Field label="CRM record"><select name="target" key={kind} required><option value="">Choose a record</option>
        {targets?.map(item=><option value={item.id} key={item.id}>{item.title}</option>)}</select></Field>
    </>}
    <Field label="Meeting title"><input name="title" required maxLength={250} defaultValue={initial?.details.title}/></Field>
    <Field label="Description"><textarea name="description" maxLength={3000} defaultValue={initial?.details.description}/></Field>
    <div className="form-grid">
      <Field label="Start date and time with UTC offset"><input name="start" required defaultValue={initial?.details.start||meetingTime(start,zone)}/></Field>
      <Field label="End date and time with UTC offset"><input name="end" required defaultValue={initial?.details.end||meetingTime(end,zone)}/></Field>
    </div>
    <Field label="IANA time zone"><input name="zone" required defaultValue={zone}/></Field>
    {liveInvites&&<Field label="Attendee emails, separated by commas"><textarea name="attendees" defaultValue={initial?.details.attendees.join(', ')}/></Field>}
    <InvitationCheck enabled={liveInvites}/>
  </FormModal>;
}

export function GmailInbox() {
  const api=useWorkspaceApi();
  const state=useData<GoogleIntegration>(integrationPath,api.w.role!=='representative');
  const enabled=api.w.role!=='representative'&&(state.data?.configured||!!state.data?.connection);
  const [opened,setOpened]=useState('');
  const [linking,setLinking]=useState(false);
  const threads=useData<GmailThread[]>('/gmail/threads',!!enabled);
  const thread=useData<GmailThread>('/gmail/threads/'+opened,!!enabled&&!!opened);
  const leads=useData<{items:Lead[]}>('/leads?limit=100',linking);
  if(!enabled) return null;
  return <section className="panel section">
    <div className="section-head"><h2>Gmail conversations</h2><Btn onClick={()=>void threads.refetch()}>Refresh Gmail inbox</Btn></div>
    <Failure error={threads.error}/>{threads.isPending&&<Loading/>}
    {threads.data?.length===0&&<Empty>No imported Gmail conversations. <Link to="/automations#google-integrations">Open Google integrations</Link></Empty>}
    {threads.data?.map(item=><button className="draft-row" key={item.id} onClick={()=>setOpened(item.id)}>
      <span className="mark tone-0"><Mail size={18}/></span>
      <span className="preserve"><b>{item.title}</b><small className="block muted">{item.lead_id?'Linked to CRM':'Unmatched'}</small></span>
      <small className="muted">{timestamp(item.last_message_at,api.w.timezone)}</small>
    </button>)}
    {opened&&!linking&&<Modal title={thread.data?.title||'Gmail conversation'} wide onClose={()=>setOpened('')} footer={thread.data&&(
      thread.data.lead_id?<Link className="btn" to={'/leads/'+thread.data.lead_id+'?tab=activity'}>Open lead activity</Link>:
        <Btn primary onClick={()=>setLinking(true)}>Link to a lead</Btn>)}>
      <Failure error={thread.error}/>{thread.isPending&&<Loading/>}
      {thread.data?.messages.map(message=><article className="automation-step" key={message.provider_id}>
        <h3>{message.title}</h3><p className="preserve muted">{message.direction} · {message.sender||'Unknown sender'} · {timestamp(message.occurred_at,api.w.timezone)}</p>
        <p className="preserve">{message.body||'No plain text content.'}</p>
      </article>)}
    </Modal>}
    {linking&&<FormModal title="Link Gmail conversation to a lead" submit="Confirm link" onClose={()=>setLinking(false)} onSubmit={async form=>{
      await api.fetch('/gmail/threads/'+opened+'/link',request('POST',{leadId:value(form,'lead')}));
      setLinking(false);
      await api.refresh();
    }}>
      <Failure error={leads.error}/>
      <Field label="Lead"><select name="lead" required><option value="">Choose a lead</option>{leads.data?.items.filter(lead=>lead.status!=='Archived').map(lead=>
        <option value={lead.id} key={lead.id}>{lead.name} · {lead.company}</option>)}</select></Field>
    </FormModal>}
  </section>;
}
