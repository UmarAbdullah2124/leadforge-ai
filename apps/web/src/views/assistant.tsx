import { useState } from 'react';
import { Link,useSearchParams } from 'react-router-dom';
import { portfolioAssistantQuestions,type AssistantAction,type AssistantRecord,type AssistantTurn,type Lead } from '@leadforge/shared';
import { knowledgeHref,knowledgeLabel,RequestError,request,useAccount,useData,useWorkspaceApi } from '../client';
import { Badge,Btn,Empty,Failure,Field,Heading,Loading,Modal,useAction,useRetryWait } from '../ui';

function recordHref(record:AssistantRecord) {
  switch(record.kind) {
    case 'lead': return '/leads/'+record.id;
    case 'deal': return '/pipeline?deal='+record.id;
    case 'task': return '/tasks?task='+record.id;
    case 'pipeline': return '/pipeline';
  }
}
function resultLink(result:NonNullable<AssistantAction['result']>) {
  if(result.kind==='draft_job') return <Link to={'/leads/'+result.leadId+'?tab=drafts'}>Open lead drafts</Link>;
  return <Link to={recordHref(result)}>Open {result.kind}</Link>;
}

function ActionFields({suggestion}:{suggestion:AssistantAction}) {
  return <dl className="facts compact">
    {suggestion.target&&<div><dt>Record</dt><dd><Link to={recordHref(suggestion.target)}>{suggestion.target.label}</Link></dd></div>}
    {suggestion.fields.map(field=><div key={field.label}><dt>{field.label}</dt><dd>
      {field.previous!==undefined&&<span className="muted">{field.previous} → </span>}{field.value}
    </dd></div>)}
  </dl>;
}

function ActionCard({suggestion}:{suggestion:AssistantAction}) {
  const api=useWorkspaceApi();
  const [confirming,setConfirming]=useState(false);
  const action=useAction();
  async function decide(decision:'confirm'|'reject') {
    await api.fetch('/assistant/actions/'+suggestion.id,request('POST',decision==='confirm'?{decision,confirmed:true}:{decision}));
    setConfirming(false);
    await api.refresh();
  }
  function close() {
    if(action.busy) return;
    setConfirming(false);
    action.clear();
  }
  return <section className="assistant-proposal" aria-label={suggestion.title}>
    <div className="section-head"><h4>{suggestion.title}</h4><Badge tone={suggestion.state==='confirmed'?'green':suggestion.state==='rejected'?'gray':'gold'}>
      {suggestion.state==='confirmed'?'Confirmed':suggestion.state==='rejected'?'Rejected':'Needs confirmation'}</Badge></div>
    <ActionFields suggestion={suggestion}/>
    {suggestion.state==='pending'&&<div className="actions">
      <Btn disabled={action.busy} onClick={()=>void action.run(()=>decide('reject'))}>Reject suggestion</Btn>
      <Btn primary disabled={action.busy} onClick={()=>{action.clear();setConfirming(true);}}>Review action</Btn>
    </div>}
    {!confirming&&<Failure error={action.error}/>}
    {suggestion.result&&<p className="notice" role="status">
      {suggestion.result.kind==='draft_job'?'Draft generation queued.':'CRM change saved.'} {resultLink(suggestion.result)}
    </p>}
    {confirming&&<Modal title="Confirm assistant action?" sub={suggestion.title} onClose={close} footer={<>
      <Btn disabled={action.busy} onClick={close}>Cancel</Btn>
      <Btn primary disabled={action.busy} onClick={()=>void action.run(()=>decide('confirm'))}>{action.busy?'Confirming…':'Confirm action'}</Btn>
    </>}>
      <Failure error={action.error}/><ActionFields suggestion={suggestion}/>
    </Modal>}
  </section>;
}

export function Assistant(){
  const api=useWorkspaceApi();
  const {portfolioGemini}=useAccount();
  const history=useData<AssistantTurn[]>('/assistant/turns',true,0);
  const [params,setParams]=useSearchParams();
  const focusedId=params.get('turn');
  const focused=useData<AssistantTurn>('/assistant/turns/'+encodeURIComponent(focusedId??''),!!focusedId,0);
  const leads=useData<{items:Lead[]}>('/leads?limit=1&sort=score',!portfolioGemini);
  const [question,setQuestion]=useState('');
  const [sent,setSent]=useState<{text:string;key:string}>();
  const action=useAction();
  const retryAt=action.error instanceof RequestError?action.error.retryAt:undefined;
  const waiting=useRetryWait(retryAt);
  const turns=focusedId?(focused.data?[focused.data]:[]):history.data??[];
  const topLead=leads.data?.items[0];
  const prompts=portfolioGemini?portfolioAssistantQuestions:['Which prospects should I contact today?','Show overdue tasks','Show pipeline by stage',
    ...(topLead?['Show lead details for '+topLead.company]:[])];
  function submit(text:string,key?:string) {
    const retryKey=key??(action.error&&sent?.text.trim()===text.trim()?sent.key:crypto.randomUUID());
    void action.run(async()=>{
      setSent({text,key:retryKey});
      await api.fetch<AssistantTurn>('/ai/chat',request('POST',{question:text.trim()},retryKey));
      setQuestion('');
      setSent(undefined);
      if(focusedId) setParams({});
      await history.refetch();
    });
  }
  return <>
    <Heading title="AI assistant" sub={portfolioGemini?'Choose a fictional example to try live Gemini tool calling and cited answers.':'Ask about CRM records and workspace documents.'} actions={<Link className="btn" to="/knowledge">View sources</Link>}/>
    <section className="panel section assistant">
      <div className="actions assistant-prompts" aria-label="Suggested questions">
        {prompts.map(prompt=><Btn key={prompt} disabled={action.busy||waiting} onClick={()=>submit(prompt)}>{prompt}</Btn>)}
      </div>
      {focusedId&&<Btn onClick={()=>setParams({})}>Show conversation history</Btn>}
      <Failure error={focusedId?focused.error:history.error}/>
      {(focusedId?focused.isPending:history.isPending)?<Loading/>:!focusedId&&!turns.length&&<Empty>{portfolioGemini?'Choose an example question to start.':'Ask a question or describe a CRM change to review.'}</Empty>}
      {!(focusedId?focused.error:history.error)&&turns.map(turn=><article className="assistant-answer" key={turn.id}>
        <h3>{turn.question}</h3>
        <p className={'preserve'+(turn.sufficient?'':' notice')}>{turn.answer}</p>
        <Badge tone="gray">{turn.provider}</Badge>
        {!!turn.records.length&&<ul className="assistant-refs" aria-label="CRM records">
          {turn.records.map(record=><li key={record.kind+':'+record.id}><Link to={recordHref(record)+(record.kind==='lead'&&/\bactivity\b/i.test(turn.question)?'?tab=activity':'')}>{record.label}</Link></li>)}
        </ul>}
        {turn.citations.map(item=><blockquote className="source-quote knowledge-preview" key={item.documentId+':'+item.part}>
          <Link to={knowledgeHref(item)} className="text-button">{knowledgeLabel(item)}</Link><p className="preserve">{item.text}</p>
        </blockquote>)}
        {turn.action&&<ActionCard suggestion={turn.action}/>}
      </article>)}
      <Failure error={action.error}/>
      {!!action.error&&sent&&<div className="actions">
        <Btn disabled={action.busy||waiting} onClick={()=>submit(sent.text,sent.key)}>Retry question</Btn>
        {waiting&&retryAt&&<small role="status">Retry available at {new Date(retryAt).toLocaleTimeString()}.</small>}
      </div>}
      {action.busy&&<p className="notice" role="status">Checking records and waiting for the AI response…</p>}
      {!portfolioGemini&&<form className="form-stack" onSubmit={event=>{event.preventDefault();submit(question);}}>
        <Field label="Your question"><textarea rows={2} minLength={2} maxLength={400} required value={question} onChange={event=>setQuestion(event.target.value)}/></Field>
        <div><Btn primary type="submit" disabled={action.busy||waiting||question.trim().length<2}>Ask assistant</Btn></div>
      </form>}
    </section>
  </>;
}
