import { useState } from 'react';
import { request,useData,useWorkspaceApi } from '../client';
import { Btn,Empty,Failure,Field,FormModal,Loading,value } from '../ui';

interface Usage {
  limit:number;used:number;recent:{kind:string;mode:string;model:string;status:string;usage_source:string;count:number;
    input_tokens:number|null;output_tokens:number|null;latency_ms:number|null;estimated_cost_usd:number|null}[];
}
interface Queue {queue:string;pending:number;failed:number;oldestSeconds:number}
const names:Record<string,string>={qualify:'Qualification',draft:'Drafting',reply_extract:'Reply analysis',assistant:'Assistant',embedding:'Embeddings'};

export function WorkspaceOperations({canEdit}:{canEdit:boolean}) {
  const api=useWorkspaceApi();
  const usage=useData<Usage>('/usage');
  const operations=useData<Queue[]>('/operations');
  const [changing,setChanging]=useState(false);
  return <>
    <section className="panel section">
      <div className="section-head"><h2>AI usage</h2>{canEdit&&usage.data&&<Btn onClick={()=>setChanging(true)}>Edit hourly limit</Btn>}</div>
      <Failure error={usage.error}/>{usage.isPending&&<Loading/>}
      {usage.data&&<><p>{usage.data.used} of {usage.data.limit} requests in the past hour</p>
        {usage.data.recent.length?<div className="table-scroll" tabIndex={0} role="region" aria-label="AI usage in the past 24 hours"><table>
          <caption>Requests in the past 24 hours</caption>
          <thead><tr><th>Operation</th><th>Provider mode and model</th><th>Outcome</th><th>Requests</th><th>Tokens in / out</th><th>Mean latency</th><th>Estimated USD</th></tr></thead>
          <tbody>{usage.data.recent.map(row=><tr key={[row.kind,row.model,row.mode,row.status,row.usage_source].join(':')}><th scope="row">{names[row.kind]}</th>
            <td>{row.mode} · {row.model}</td><td>{row.status}</td><td>{row.count}</td>
            <td>{row.input_tokens===null?row.usage_source:row.input_tokens+' / '+row.output_tokens+' ('+row.usage_source+')'}</td>
            <td>{row.latency_ms===null?'—':row.latency_ms+' ms'}</td><td>{row.estimated_cost_usd===null?'—':'$'+row.estimated_cost_usd.toFixed(6)}</td></tr>)}</tbody>
        </table></div>:<Empty>No AI usage recorded in the past 24 hours.</Empty>}</>}
    </section>
    <section className="panel section">
      <div className="section-head"><h2>Background work</h2><Btn onClick={()=>{void usage.refetch();void operations.refetch();}}>Refresh status</Btn></div>
      <Failure error={operations.error}/>{operations.isPending&&<Loading/>}
      {operations.data&&<div className="table-scroll" tabIndex={0} role="region" aria-label="Background queue status"><table>
        <thead><tr><th>Queue</th><th>Pending</th><th>Failed or blocked</th><th>Oldest pending</th></tr></thead>
        <tbody>{operations.data.map(item=><tr key={item.queue}><th scope="row">{item.queue}</th><td>{item.pending}</td><td>{item.failed}</td>
          <td>{item.pending?Math.floor(item.oldestSeconds/60)+'m '+item.oldestSeconds%60+'s':'—'}</td></tr>)}</tbody>
      </table></div>}
    </section>
    {changing&&usage.data&&<FormModal title="Set workspace AI allowance" onClose={()=>setChanging(false)} onSubmit={async form=>{
      await api.fetch('/usage/limit',request('PATCH',{limit:Number(value(form,'limit'))}));
      setChanging(false);
      await api.refresh();
    }}><Field label="AI requests per rolling hour"><input type="number" min={1} max={10000} name="limit" required defaultValue={usage.data.limit}/></Field></FormModal>}
  </>;
}
