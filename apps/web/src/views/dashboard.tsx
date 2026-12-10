import { useState } from 'react';
import { CircleDot,Clock3,Layers,Trophy } from 'lucide-react';
import { Link,useNavigate } from 'react-router-dom';
import { Area,CartesianGrid,ComposedChart,Line,ResponsiveContainer,Tooltip,XAxis,YAxis } from 'recharts';
import type { Report } from '@leadforge/shared';
import { useAccount,useData,useWorkspace } from '../client';
import { Badge,Btn,Empty,Failure,Heading,Loading,Mark,dateLabel,money } from '../ui';
import { ImportDialog,LeadEditor } from './leads';

function Chart({report}:{report:Report}){
  const ticks=report.trend.filter((_,index)=>[0,Math.floor(report.trend.length/3),Math.floor(report.trend.length*2/3),report.trend.length-1].includes(index)).map(item=>item.date);
  return <section className="panel chart-panel">
    <h2>Pipeline performance</h2>
    <div className="legend"><span><i/>Open pipeline</span><span><i/>Won revenue</span></div>
    <div className="chart" aria-hidden="true">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={report.trend} margin={{top:8,right:15,left:0,bottom:3}}>
          <CartesianGrid vertical={false} stroke="#e4e4ec" strokeDasharray="4 5"/>
          <XAxis dataKey="date" ticks={ticks} tickFormatter={date=>dateLabel(date)} tick={{fill:'#65687a',fontSize:12}} tickLine={false} axisLine={false} dy={5}/>
          <YAxis domain={[0, Math.max(200000, ...report.trend.map(item=>Math.ceil(item.openValue/50000)*50000))]} tickCount={5} tickFormatter={item=>item?money(item/1000,report.currency)+'k':money(0,report.currency)} tickLine={false} axisLine={false} tick={{fill:'#65687a',fontSize:12}}/>
          <Tooltip labelFormatter={item=>dateLabel(String(item))} formatter={item=>money(Number(item),report.currency)}/>
          <Area name="Open pipeline" type="monotone" dataKey="openValue" stroke="#8152df" strokeWidth={2.6} fill="#ede6f8" isAnimationActive={false}/>
          <Line name="Won revenue" type="monotone" dataKey="wonRevenue" stroke="#329587" strokeWidth={2.4} strokeDasharray="5 3" dot={false} isAnimationActive={false}/>
        </ComposedChart>
      </ResponsiveContainer>
    </div>
    <details className="chart-details"><summary>View chart data</summary><div className="table-scroll"><table><thead><tr><th>Date</th><th>Open pipeline</th><th>Won revenue</th></tr></thead>
      <tbody>{report.trend.map(item=><tr key={item.date}><td>{dateLabel(item.date)}</td><td>{money(item.openValue,report.currency)}</td><td>{money(item.wonRevenue,report.currency)}</td></tr>)}</tbody></table></div></details>
  </section>;
}
export function Dashboard(){
  const w=useWorkspace();
  const {localDemo,hostedDemo,portfolioGemini}=useAccount();
  const demoAgencyDemo=localDemo&&/^Demo Agency(?:$| )/.test(w.name);
  const navigate=useNavigate();
  const [importing,setImporting]=useState(false);
  const [creating,setCreating]=useState(false);
  const [lastMonth,setLastMonth]=useState(false);
  const [period,setPeriod]=useState(false);
  const previous=new Date(w.date+'T00:00:00Z');previous.setUTCDate(0);
  const last=previous.toISOString().slice(0,10);
  const data=useData<Report>('/reports/summary'+(lastMonth?'?from='+last.slice(0,7)+'-01&to='+last:''));
  const report=data.data;
  return <>
    <Heading title="Sales overview" sub={dateLabel(w.date,{weekday:'long',month:'long',day:'numeric',year:'numeric'})} actions={<>
      <div className="relative"><Btn aria-expanded={period} onClick={()=>setPeriod(!period)}>{lastMonth?'Last month':'This month'}</Btn>
        {period&&<div className="popover period-popover"><button onClick={()=>{setLastMonth(false);setPeriod(false);}}>This month</button>
          <button onClick={()=>{setLastMonth(true);setPeriod(false);}}>Last month</button><Link to="/reports">Custom report</Link></div>}</div>
      <Btn primary onClick={()=>setCreating(true)}>Add lead</Btn>
    </>}/>
    {(demoAgencyDemo||hostedDemo)&&<details className="panel section demo-guide" open={hostedDemo||undefined}>
      <summary><strong>Try the demo workflow</strong></summary>
      {portfolioGemini?<>
        <ol>
          <li>Open <Link to="/leads">Leads</Link> and qualify an existing fictional lead with Gemini.</li>
          <li>In <b>Drafts</b>, generate a follow-up or proposal. Review the draft and simulate delivery after approval.</li>
          <li>Analyze the prepared incoming reply in the <Link to="/inbox">Inbox</Link>.</li>
          <li>Try a prepared <Link to="/assistant">assistant question</Link> and open its source in the <Link to="/knowledge">knowledge base</Link>.</li>
        </ol>
        <p>Gemini uses the prepared fictional examples. CRM changes stay in your temporary workspace.</p>
      </>:<><ol>
        <li>Choose <b>Use sample CSV</b> in the import dialog. Preview and import the ready Meridian Studio row, then open the imported lead.</li>
        <li>Open Meridian, choose <b>Qualify lead</b>, then review and save the extracted fields. The sample score is 77.</li>
        <li>In <b>Drafts</b>, generate a follow-up and choose <b>Review approval</b>. For the synthetic exercise, record <b>Permitted</b>, then approve and simulate delivery.</li>
        <li>Convert Meridian to a deal and move it to Proposal or Won on the <Link to="/pipeline">pipeline</Link>.</li>
        <li>Add a follow-up from the deal, choose <b>Open follow-up</b>, then mark it complete.</li>
      </ol>
      <p>Use the sample records throughout. AI output and email delivery are simulated.</p>
      <Btn primary onClick={()=>setImporting(true)}>Start with the sample CSV</Btn>
      </>}
    </details>}
    <Failure error={data.error}/>{data.isPending&&<Loading/>}
    {report&&<>
      <section className="briefing">
        <div className="briefing-content">
          <div className="briefing-label">Daily sales briefing</div>
          <h2>{report.priority.length?report.priority.length+' '+(report.priority.length===1?'lead needs':'leads need')+' your attention':'Your priority queue is clear'}</h2>
          <p>{report.priority[0]?.company==='Horizon Commerce'?'Horizon Commerce requested a proposal. Start there.'
            :report.priority[0]?report.priority[0].company+' has the highest qualification score.':'New high-priority prospects will appear here.'}</p>
          <a href="#priority-leads" className="btn">Review priority leads</a>
        </div>
      </section>
      <section className="metrics" aria-label="Sales metrics">
        {([
          ['Open pipeline',money(report.openValue,report.currency),report.openCount+' active deals','/pipeline',Layers,'purple'],
          ['Won revenue',money(report.wonRevenue,report.currency),report.wonCount+' closed won','/reports',Trophy,'green'],
          ['Lead conversion',report.cohort?report.conversion+'%':'Unavailable',report.converted+' of '+report.cohort+' leads','/reports',CircleDot,'blue'],
          ['Overdue tasks',String(report.overdue),'Follow-up needed','/tasks?filter=Overdue',Clock3,'orange'],
        ] as const).map(([label,number,description,to,Icon,tone])=><Link key={label} to={to} className="panel metric">
          <div className="metric-label"><span className={'metric-icon '+tone}><Icon size={16} aria-hidden/></span>{label}</div>
          <strong>{number}</strong><small>{description}</small>
        </Link>)}
      </section>
      <div className="overview-grid">
        <Chart report={report}/>
        <section className="panel priority-panel" id="priority-leads" tabIndex={-1}><h2>Priority leads</h2><p className="muted">Ranked by qualification score</p>
          {report.priority.length?report.priority.map(lead=><Link className="priority-row" key={lead.id} to={'/leads/'+lead.id}>
            <Mark name={lead.company}/><span><b>{lead.company}</b><small>{lead.name}</small></span><Badge tone="green">{lead.score}</Badge>
          </Link>):<Empty>No open, high-priority leads.</Empty>}
        </section>
      </div>
      <section className="panel followups"><div className="section-head"><div><h2>Follow-ups</h2><p className="muted">{report.today} due today</p></div><Link to="/tasks" className="btn">View tasks</Link></div>
        {report.followups.length?report.followups.map(task=><Link key={task.id} to={'/tasks?filter='+(task.due<w.date?'Overdue':'Today')} className="followup-row">
          <span>{task.title}</span><span className="muted">{dateLabel(task.due)}</span></Link>):<Empty>No outstanding follow-ups for today.</Empty>}
      </section>
    </>}
    {creating&&<LeadEditor onClose={()=>setCreating(false)}/>}
    {importing&&<ImportDialog onClose={()=>setImporting(false)} onImported={ids=>{
      setImporting(false);
      navigate('/leads',{state:{imported:ids}});
    }}/>}
  </>;
}
