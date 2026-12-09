import { useEffect,useState } from 'react';
import { Link } from 'react-router-dom';
import {
  automationConditionFields,automationRule,automationTriggers,priorities,stages,tones,
  type AutomationAction,type AutomationCondition,type AutomationPayload,type AutomationRule,type AutomationRun,type AutomationVersion,
} from '@leadforge/shared';
import { request,useData,useWorkspaceApi } from '../client';
import { Badge,Btn,Empty,Failure,Field,FormModal,Heading,Loading,Modal,Options,Status,dateLabel,useAction } from '../ui';
import { GoogleIntegrations } from './google';

interface RulesFeed {items:AutomationVersion[];history:AutomationRun[];usage:{provider:string;state:string;count:number}[]}
const actionLabels:Record<AutomationAction['type'],string>={
  create_follow_up:'Create assigned follow-up',notify:'Notify assigned teammate',generate_draft:'Generate draft',
  recommend_update:'Recommend lead update',suppress_outreach:'Suppress pending outreach',
};
const conditionLabels:Record<AutomationCondition['field'],string>={
  score:'Minimum qualification score',coverage:'Minimum evidence factors',priority:'Lead priority',previousPriority:'Previous priority',
  stage:'Deal stage',previousStage:'Previous deal stage',taskPriority:'Task priority',proposalRequested:'Proposal requested',
};
const actionDefaults:Record<AutomationAction['type'],AutomationAction>={
  create_follow_up:{type:'create_follow_up',title:'Review lead',priority:'Medium',dueDays:1},
  notify:{type:'notify',title:'Follow-up due'},
  generate_draft:{type:'generate_draft',purpose:'Proposal',tone:'Professional'},
  recommend_update:{type:'recommend_update',field:'requirements',value:''},
  suppress_outreach:{type:'suppress_outreach'},
};
const conditionDefaults:Record<AutomationCondition['field'],AutomationCondition>={
  score:{field:'score',op:'gte',value:75},coverage:{field:'coverage',op:'gte',value:4},priority:{field:'priority',op:'eq',value:'High'},
  previousPriority:{field:'previousPriority',op:'eq',value:'Medium'},stage:{field:'stage',op:'eq',value:'Negotiation'},
  previousStage:{field:'previousStage',op:'eq',value:'Proposal'},taskPriority:{field:'taskPriority',op:'eq',value:'Medium'},
  proposalRequested:{field:'proposalRequested',op:'eq',value:true},
};
const examples:AutomationRule[]=[
  {name:'High-priority lead review',trigger:'Lead qualification completed',enabled:true,
    conditions:[conditionDefaults.score,conditionDefaults.coverage],actions:[actionDefaults.create_follow_up]},
  {name:'Negotiation follow-up',trigger:'Deal stage changed',enabled:true,conditions:[conditionDefaults.stage],
    actions:[{type:'create_follow_up',title:'Follow up on negotiation',dueDays:1,priority:'High'}]},
  {name:'Due and overdue task reminder',trigger:'Task due',enabled:true,conditions:[],actions:[actionDefaults.notify]},
  {name:'Proposal requested in reply',trigger:'Conversation analysis completed',enabled:true,
    conditions:[conditionDefaults.proposalRequested],actions:[actionDefaults.generate_draft]},
  {name:'Confirmed opt-out suppression',trigger:'Outreach opt-out',enabled:true,conditions:[],actions:[actionDefaults.suppress_outreach]},
];
const blank:AutomationRule={name:'',trigger:'Lead qualification completed',enabled:true,conditions:[],actions:[actionDefaults.create_follow_up]};
const definition=({name,trigger,conditions,actions,enabled}:AutomationRule)=>({name,trigger,conditions,actions,enabled});
function sourceLink(source:AutomationPayload) {
  if(source.activityId&&source.leadId) return <Link to={'/leads/'+source.leadId+'?tab=activity'}>Open triggering conversation</Link>;
  if(source.taskId) return <Link to={'/tasks?task='+source.taskId}>Open triggering task</Link>;
  if(source.dealId) return <Link to={'/pipeline?deal='+source.dealId}>Open triggering deal</Link>;
  if(source.contactId) return <Link to="/contacts">Open contacts</Link>;
  if(source.leadId) return <Link to={'/leads/'+source.leadId}>Open triggering lead</Link>;
}

function ConditionEditor({condition,fields,onChange}:{condition:AutomationCondition;fields:readonly AutomationCondition['field'][];onChange:(value:AutomationCondition)=>void}){
  return <>
    <Field label="Condition field"><select value={condition.field} onChange={event=>onChange(conditionDefaults[event.target.value as AutomationCondition['field']])}>
      {fields.map(field=><option key={field} value={field}>{conditionLabels[field]}</option>)}
    </select></Field>
    {condition.op==='gte'?<Field label="At least"><input type="number" required min={0} max={condition.field==='coverage'?5:100}
      value={condition.value} onChange={event=>onChange({...condition,value:Number(event.target.value)})}/></Field>
    :condition.field==='proposalRequested'?<Field label="Equals"><select value={String(condition.value)}
      onChange={event=>onChange({...condition,value:event.target.value==='true'})}><option value="true">Yes</option><option value="false">No</option></select></Field>
    :<Field label="Equals"><select value={condition.value} onChange={event=>onChange({...condition,value:event.target.value} as AutomationCondition)}>
      <Options items={condition.field==='stage'||condition.field==='previousStage'?stages:condition.field==='taskPriority'?priorities:['Unscored',...priorities]}/>
    </select></Field>}
  </>;
}

function ActionEditor({action,trigger,onChange}:{action:AutomationAction;trigger:AutomationRule['trigger'];onChange:(value:AutomationAction)=>void}){
  const types=(Object.keys(actionLabels) as AutomationAction['type'][]).filter(type=>
    (type!=='suppress_outreach'||trigger==='Outreach opt-out')&&(type!=='generate_draft'||trigger!=='Outreach opt-out'));
  return <>
    <Field label="Action type"><select value={action.type} onChange={event=>onChange(actionDefaults[event.target.value as AutomationAction['type']])}>
      {types.map(type=><option value={type} key={type}>{actionLabels[type]}</option>)}
    </select></Field>
    {(action.type==='create_follow_up'||action.type==='notify')&&<Field label="Action title">
      <input required maxLength={250} value={action.title} onChange={event=>onChange({...action,title:event.target.value})}/>
    </Field>}
    {action.type==='create_follow_up'&&<>
      <Field label="Priority"><select value={action.priority} onChange={event=>onChange({...action,priority:event.target.value as typeof action.priority})}><Options items={priorities}/></select></Field>
      <Field label="Days until due"><input type="number" min={0} max={30} required value={action.dueDays} onChange={event=>onChange({...action,dueDays:Number(event.target.value)})}/></Field>
    </>}
    {action.type==='generate_draft'&&<>
      <Field label="Draft purpose"><select value={action.purpose} onChange={event=>onChange({...action,purpose:event.target.value as typeof action.purpose})}><Options items={['Follow-up','Introduction','Proposal']}/></select></Field>
      <Field label="Tone"><select value={action.tone} onChange={event=>onChange({...action,tone:event.target.value as typeof action.tone})}><Options items={tones}/></select></Field>
    </>}
    {action.type==='recommend_update'&&<>
      <Field label="Lead field"><select value={action.field} onChange={event=>onChange({...action,field:event.target.value as typeof action.field})}>
        <option value="timeline">Timeline</option><option value="requirements">Requirements</option><option value="objections">Objections</option>
      </select></Field>
      <Field label="Suggested value"><textarea rows={2} maxLength={500} required value={action.value} onChange={event=>onChange({...action,value:event.target.value})}/></Field>
    </>}
  </>;
}

function RuleEditor({initial,onClose}:{initial:AutomationRule|AutomationVersion;onClose:()=>void}){
  const api=useWorkspaceApi();
  const [rule,setRule]=useState(()=>definition(initial));
  const current='id' in initial?initial:null;
  const fields=automationConditionFields[rule.trigger];
  return <FormModal wide title={current?'Edit rule':'Create rule'} submit={current?'Save version':'Create rule'} onClose={onClose} onSubmit={async()=>{
    const parsed=automationRule.safeParse(rule);
    if(!parsed.success) throw new Error(parsed.error.issues[0].message);
    await api.fetch('/rules'+(current?'/'+current.id:''),request(current?'PUT':'POST',{...parsed.data,expectedVersion:current?.version}));
    await api.refresh();onClose();
  }}>
    <Field label="Rule name"><input required maxLength={250} value={rule.name} onChange={event=>setRule({...rule,name:event.target.value})}/></Field>
    <Field label="Trigger"><select value={rule.trigger} onChange={event=>{
      const trigger=event.target.value as AutomationRule['trigger'];
      const available=rule.actions.filter(action=>(trigger==='Outreach opt-out'||action.type!=='suppress_outreach')&&
        (trigger!=='Outreach opt-out'||action.type!=='generate_draft'));
      setRule({...rule,trigger,conditions:rule.conditions.filter(condition=>automationConditionFields[trigger].includes(condition.field)),
        actions:available.length?available:[actionDefaults.notify]});
    }}><Options items={automationTriggers}/></select></Field>
    <section className="form-stack"><h3>Conditions</h3>
      {rule.conditions.length===0&&<p className="muted">Runs for every eligible event on this trigger.</p>}
      {rule.conditions.map((condition,index)=><fieldset key={index} className="automation-step">
        <legend>Condition {index+1}</legend>
        <ConditionEditor condition={condition} fields={fields}
          onChange={value=>setRule({...rule,conditions:rule.conditions.map((item,i)=>i===index?value:item)})}/>
        <Btn onClick={()=>setRule({...rule,conditions:rule.conditions.filter((_,i)=>i!==index)})}>Remove condition</Btn>
      </fieldset>)}
      {!!fields.length&&<div><Btn disabled={rule.conditions.length>=6} onClick={()=>
        setRule({...rule,conditions:[...rule.conditions,conditionDefaults[fields[0]]]})}>Add condition</Btn></div>}
    </section>
    <section className="form-stack"><h3>Actions</h3>
      {rule.actions.map((item,index)=><fieldset key={index} className="automation-step">
        <legend>Action {index+1}</legend>
        <ActionEditor action={item} trigger={rule.trigger} onChange={value=>setRule({...rule,actions:rule.actions.map((action,i)=>i===index?value:action)})}/>
        {rule.actions.length>1&&<Btn onClick={()=>setRule({...rule,actions:rule.actions.filter((_,i)=>i!==index)})}>Remove action</Btn>}
      </fieldset>)}
      <div><Btn disabled={rule.actions.length>=4} onClick={()=>setRule({...rule,actions:[...rule.actions,actionDefaults.notify]})}>Add action</Btn></div>
    </section>
    <label className="actions"><input type="checkbox" checked={rule.enabled} onChange={event=>setRule({...rule,enabled:event.target.checked})}/> Enabled</label>
  </FormModal>;
}

function VersionHistory({rule,onClose}:{rule:AutomationVersion;onClose:()=>void}){
  const versions=useData<AutomationVersion[]>('/rules/'+rule.id+'/versions');
  const {w}=useWorkspaceApi();
  return <Modal title="Rule version history" sub={rule.name} wide onClose={onClose}>
    <Failure error={versions.error}/>{versions.isPending&&<Loading/>}
    {versions.data?.map(item=><section key={item.version} className="automation-step">
      <h3>Version {item.version} · {item.name}</h3>
      <p className="muted">{dateLabel(item.createdAt,{timeZone:w.timezone,dateStyle:'medium',timeStyle:'short'})} · {item.enabled?'Enabled':'Disabled'}</p>
      <p>{item.trigger}</p>
      {item.conditions.length>0&&<ul>{item.conditions.map((condition,i)=><li key={i}>{conditionLabels[condition.field]} {String(condition.value)}</li>)}</ul>}
      <ul>{item.actions.map((action,i)=><li key={i}>{actionLabels[action.type]} {'title' in action?' · '+action.title:'purpose' in action?' · '+action.purpose:'field' in action?' · '+action.field:''}</li>)}</ul>
    </section>)}
  </Modal>;
}

export function Automations(){
  const api=useWorkspaceApi();
  const staff=api.w.role!=='representative';
  const owner=api.w.role==='owner';
  const query=useData<RulesFeed>('/rules',staff);
  const [editor,setEditor]=useState<AutomationRule|AutomationVersion|null>(null);
  const [versions,setVersions]=useState<AutomationVersion|null>(null);
  const action=useAction();
  const timestamp=(value:string)=>dateLabel(value,{timeZone:api.w.timezone,dateStyle:'medium',timeStyle:'short'});
  useEffect(()=>{
    if(!staff) return;
    const timer=setInterval(()=>void query.refetch(),2500);
    return ()=>clearInterval(timer);
  },[staff,query.refetch]);
  return <>
    <Heading title="Automations" sub="Configure workspace rules and inspect their results." actions={owner&&<Btn primary onClick={()=>setEditor(blank)}>Create rule</Btn>}/>
    <Failure error={query.error||action.error}/>{staff&&query.isPending&&<Loading/>}
    <div className="settings-grid">
      <section className="panel section"><div className="section-head"><h2>Rules</h2>{staff&&<Btn onClick={()=>void query.refetch()}>Refresh</Btn>}</div>
        {!staff?<Empty>Owners and managers can view workspace rules.</Empty>:query.data?.items.length?query.data.items.map(item=>
        <div className="integration-row automation-row" key={item.id}>
          <span><b>{item.name}</b><small className="block muted">Version {item.version} · {item.trigger} · {item.actions.length} action(s)</small></span>
          <div className="actions"><Badge tone={item.enabled?'green':'gray'}>{item.enabled?'Enabled':'Disabled'}</Badge>
            <Btn onClick={()=>setVersions(item)}>Versions</Btn>{owner&&<>
              <Btn onClick={()=>setEditor(item)}>Edit</Btn>
              <Btn disabled={action.busy} onClick={()=>void action.run(async()=>{
                await api.fetch('/rules/'+item.id,request('PUT',{...definition(item),enabled:!item.enabled,expectedVersion:item.version}));await api.refresh();
              })}>{item.enabled?'Disable':'Enable'}</Btn>
            </>}
          </div>
        </div>):<Empty>No rules created.</Empty>}
      </section>
      {owner&&<section className="panel section"><h2>Rule examples</h2>
        {examples.map(item=><div className="integration-row automation-row" key={item.name}><span><b>{item.name}</b>
          <small className="block muted">{item.trigger}</small></span><Btn onClick={()=>setEditor(item)}>Use example</Btn></div>)}
      </section>}
    </div>
    {staff&&<section className="panel section audit"><h2>Run history</h2>
      {query.data?.history.length?query.data.history.map(run=><article className="automation-step" key={run.id}>
        <div className="section-head"><h3>{run.name}</h3><Status value={run.state}/></div>
        <p className="muted">Version {run.version} · {run.trigger} · Triggered {timestamp(run.eventAt)}</p>
        {sourceLink(run.source)}
        <ul className="automation-results">{run.actions.map(item=><li key={item.id}>
          <div className="actions"><b>{actionLabels[item.type]}</b><Status value={item.state}/>
            <span className="muted">{item.attempts} {item.attempts===1?'attempt':'attempts'}</span></div>
          {item.result&&<p>{item.result.detail} {item.result.href&&<Link to={item.result.href}>View result</Link>}</p>}
          {item.result?.jobState&&<small className="muted">Draft job {item.result.jobState}{item.result.jobError?' · '+item.result.jobError:''}</small>}
          {item.error&&<p>{item.error}</p>}
          {item.finishedAt?<small className="muted">{timestamp(item.finishedAt)}</small>:
            item.state==='Queued'&&item.attempts>0?<small className="muted">Next attempt {timestamp(item.nextAttemptAt)}</small>:null}
        </li>)}</ul>
        {owner&&run.state==='Failed'&&run.actions.some(item=>item.retryable)&&<Btn disabled={action.busy} onClick={()=>void action.run(async()=>{
          await api.fetch('/runs/'+run.id+'/retry',request('POST',{}));await api.refresh();
        })}>Retry failed actions</Btn>}
      </article>):<Empty>No runs recorded.</Empty>}
    </section>}
    <GoogleIntegrations/>
    {staff&&<section className="panel section"><h2>AI usage</h2>{query.data?.usage.length?query.data.usage.map(item=><div className="integration-row" key={item.provider+item.state}>
      <span>{item.provider} · {item.state}</span><b>{item.count}</b></div>):<p className="muted">No jobs recorded.</p>}</section>}
    {editor&&<RuleEditor initial={editor} onClose={()=>setEditor(null)}/>}
    {versions&&<VersionHistory rule={versions} onClose={()=>setVersions(null)}/>}
  </>;
}
