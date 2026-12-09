import { useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData,useQuery } from '@tanstack/react-query';
import { openStages,stages,type Member,type StageDefaults } from '@leadforge/shared';
import type { Analytics } from '../../../api/src/services/analytics';
import { request,useData,useWorkspaceApi } from '../client';
import { Btn,Empty,Failure,Field,FormModal,Heading,Loading,Options,download,money,useAction,value } from '../ui';

const rate=(count:number,total:number)=>total?new Intl.NumberFormat(undefined,{style:'percent',maximumFractionDigits:1}).format(count/total):'Unavailable';
const month=(date:string)=>new Date(date+'-01T00:00:00Z').toLocaleDateString(undefined,{timeZone:'UTC',month:'short',year:'numeric'});

export function Reports() {
  const api=useWorkspaceApi(),{w}=api;
  const staff=w.role!=='representative';
  const [filters,setFilters]=useState({from:w.date.slice(0,7)+'-01',to:w.date});
  const [editing,setEditing]=useState(false);
  const query='?'+new URLSearchParams(filters);
  const feed=useQuery({queryKey:[...api.keys,'/reports/analytics',query],
    queryFn:()=>api.fetch<Analytics>('/reports/analytics'+query),placeholderData:keepPreviousData});
  const defaults=useData<StageDefaults>('/forecast/defaults');
  const members=useData<Member[]>('/members',staff);
  const action=useAction();
  const result=feed.data;
  return <>
    <Heading title="Reports" sub="Sales performance and forecast estimates" actions={staff&&<Btn disabled={!result||feed.isPlaceholderData||action.busy} onClick={()=>void action.run(async()=>{
      const csv=await api.fetch<string>('/reports/export'+query);
      download('leadforge-report-'+filters.from+'-'+filters.to+'.csv',csv,'text/csv;charset=utf-8');
    })}>Export CSV</Btn>}/>
    <Failure error={feed.error||action.error||members.error||defaults.error}/>
    <form className="filters report-filters" onSubmit={event=>{
      event.preventDefault();
      const fields=new FormData(event.currentTarget);
      const next=Object.fromEntries([...fields.entries()].flatMap(([key,item])=>item?[[key,String(item)]]:[]));
      setFilters({...next,from:value(fields,'from'),to:value(fields,'to')});
    }}>
      <Field label="From"><input name="from" type="date" defaultValue={filters.from} required max={w.date}/></Field>
      <Field label="Through"><input name="to" type="date" defaultValue={filters.to} required max={w.date}/></Field>
      {staff&&<Field label="Owner"><select name="owner"><option value="">All owners</option>{members.data?.map(member=><option key={member.id} value={member.id}>{member.name}</option>)}</select></Field>}
      <Field label="Deal stage"><select name="stage"><option value="">All stages</option><Options items={stages}/></select></Field>
      <Field label="Lead source"><select name="source"><option value="">All sources</option><Options items={result?.sourceOptions||[]}/></select></Field>
      <Field label="Currency"><select name="currency"><option value="">All currencies</option><Options items={result?.currencyOptions||[]}/></select></Field>
      <Btn type="submit" primary>Apply filters</Btn>
    </form>
    {(feed.isPending||feed.isPlaceholderData)&&<Loading/>}
    {result&&<>
      <div className="metrics">
        <div className="panel metric"><span>Lead conversion</span><strong>{rate(result.converted,result.leads)}</strong><small>{result.converted} of {result.leads} cohort leads</small></div>
        <div className="panel metric"><span>Follow-up completion</span><strong>{rate(result.completed,result.due)}</strong><small>{result.completed} of {result.due} due tasks</small></div>
        <div className="panel metric"><span>At-risk deals</span><strong>{result.riskCount}</strong><small>Current open pipeline</small></div>
      </div>
      <section className="panel section"><h2>Sales by currency</h2>
        {result.totals.length?<div className="table-scroll" tabIndex={0} aria-label="Sales by currency" role="region"><table>
          <thead><tr><th>Currency</th><th>Open pipeline</th><th>Won</th><th>Lost</th><th>Win rate</th><th>Average deal</th></tr></thead>
          <tbody>{result.totals.map(item=><tr key={item.currency}><th scope="row">{item.currency}</th>
            <td>{money(item.openValue,item.currency)} <small>({item.open})</small></td>
            <td>{money(item.wonValue,item.currency)} <small>({item.won})</small></td>
            <td>{money(item.lostValue,item.currency)} <small>({item.lost})</small></td>
            <td>{rate(item.won,item.won+item.lost)}</td><td>{money(item.averageValue,item.currency)}</td></tr>)}</tbody>
        </table></div>:<Empty>No deals match this report.</Empty>}
      </section>
      <section className="panel section"><h2>Stage distribution and aging</h2>
        {result.totals.length?<div className="table-scroll" tabIndex={0} aria-label="Stage distribution and aging" role="region"><table>
          <thead><tr><th>Currency</th><th>Stage</th><th>Deals</th><th>Share of deals</th><th>Value</th><th>Average days in stage</th></tr></thead>
          <tbody>{result.totals.flatMap(total=>stages.map(stage=>{
            const item=result.stages.find(row=>row.currency===total.currency&&row.stage===stage);
            const count=item?.count??0;
            return <tr key={total.currency+stage}><td>{total.currency}</td><th scope="row">{stage}</th><td>{count}</td>
              <td><meter aria-label={total.currency+' '+stage+' share'} max={total.deals} value={count}/>{' '+rate(count,total.deals)}</td>
              <td>{money(item?.value??0,total.currency)}</td><td>{item?.averageDays??'Unavailable'}</td></tr>;
          }))}</tbody>
        </table></div>:<Empty>No stages to display.</Empty>}
      </section>
      <section className="panel section"><div className="section-head"><h2>Monthly forecast estimates</h2>
        {w.role==='owner'&&defaults.data&&<Btn onClick={()=>setEditing(true)}>Edit stage probabilities</Btn>}</div>
        <p className="muted">Expected close dates from today through the next five calendar months. {result.unscheduled} open deals have no expected close date.</p>
        {defaults.data&&<p>{openStages.map(stage=>stage+' '+rate(defaults.data![stage],1)).join(' · ')}</p>}
        {result.forecast.length?<div className="table-scroll" tabIndex={0} aria-label="Monthly forecast estimates" role="region"><table>
          <thead><tr><th>Expected close</th><th>Currency</th><th>Deals</th><th>Pipeline value</th><th>Weighted estimate</th></tr></thead>
          <tbody>{result.forecast.map(item=><tr key={item.month+item.currency}><th scope="row">{month(item.month)}</th><td>{item.currency}</td>
            <td>{item.count}</td><td>{money(item.amount,item.currency)}</td><td>{money(item.weighted,item.currency)}</td></tr>)}</tbody>
        </table></div>:<Empty>No open deals are scheduled to close in the forecast window.</Empty>}
      </section>
      <section className="panel section"><h2>At-risk deals</h2>
        <p className="muted">Thirty or more days in stage, a missed expected close, or an overdue follow-up.</p>
        {result.risks.map(item=><div className="integration-row" key={item.id}><Link to={'/pipeline?deal='+item.id}>{item.title}</Link>
          <span>{item.stage} · {item.age} days{item.overdue?' · Overdue follow-up':''}{item.past_due?' · Close date passed':''}</span>
          <span>{money(item.amount,item.currency)}</span></div>)}
        {result.riskCount>result.risks.length&&<small>Showing {result.risks.length} of {result.riskCount}</small>}
        {!result.risks.length&&<Empty>No at-risk deals match these filters.</Empty>}
      </section>
      <section className="panel section"><h2>Lead sources</h2>
        {result.sources.map(item=><div className="integration-row" key={item.source}><b>{item.source}</b><span>{item.converted} of {item.leads} converted · {rate(item.converted,item.leads)}</span></div>)}
        {!result.sources.length&&<Empty>No lead sources match this cohort.</Empty>}
      </section>
      {staff&&<section className="panel section"><h2>Sales representative performance</h2>
        {result.people.map(person=><div className="integration-row" key={person.id}>
          <b>{person.name}</b><span>{person.converted}/{person.leads} leads converted · {rate(person.converted,person.leads)}</span>
          <span>{person.completed}/{person.due} follow-ups complete · {rate(person.completed,person.due)}</span>
          {person.results.map(item=><span key={item.currency}>{money(item.wonValue,item.currency)} won · {item.won} won · {item.lost} lost</span>)}
        </div>)}
        {!result.people.length&&<Empty>No team members match these filters.</Empty>}
      </section>}
    </>}
    {editing&&defaults.data&&<FormModal title="Edit stage probabilities" onClose={()=>setEditing(false)} onSubmit={async form=>{
      await api.fetch('/forecast/defaults',request('PATCH',Object.fromEntries(openStages.map(stage=>[stage,Number(value(form,stage))/100]))));
      setEditing(false);
      await api.refresh();
    }}>
      <p>New defaults apply to open deals using their stage probability.</p>
      {openStages.map(stage=><Field key={stage} label={stage+' probability (%)'}><input name={stage} type="number" min={0} max={100}
        step=".01" required defaultValue={Math.round(defaults.data![stage]*10000)/100}/></Field>)}
    </FormModal>}
  </>;
}
