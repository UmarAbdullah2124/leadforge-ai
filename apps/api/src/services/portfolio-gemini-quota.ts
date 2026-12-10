import { randomUUID } from 'node:crypto';
import { first,meterPool,transaction } from '../db';
import { portfolioChatModel,portfolioEmbeddingModel } from '../demo';
import { ProviderRequestError } from '../provider-json';
import type { ProviderOutcome } from '../provider-coordination';
import type { PoolClient } from 'pg';

type Permit={id:string;model:string;probe:boolean};
type Circuit={open_until:Date|null;pause_until:Date|null;first_failure_at:Date|null;failures:number};
const limits={
  [portfolioChatModel]:{minute:8,input:120_000,day:48,workspace:12},
  [portfolioEmbeddingModel]:{minute:10,input:22_000,day:80,workspace:12},
};

function lowerLimit(name:string,fallback:number) {
  const value=Number(process.env['PORTFOLIO_GEMINI_'+name]??fallback);
  if(!Number.isSafeInteger(value)||value<1||value>fallback) throw new Error('Invalid portfolio Gemini allowance '+name);
  return value;
}

async function lock(db:PoolClient) {
  await db.query("set local lock_timeout='750ms'");
  await db.query('select pg_advisory_xact_lock(71943452)');
}

function limited(message:string,ms:number,retryable=false) {
  return new ProviderRequestError('PROVIDER_RATE_LIMIT',message,retryable,ms);
}

export async function acquirePortfolioGemini(w:string|undefined,model:string,body:string):Promise<Permit|null> {
  if(!w||!Object.hasOwn(limits,model)) throw new ProviderRequestError('PROVIDER_RESPONSE','This workspace cannot use portfolio Gemini.',false);
  const base=limits[model as keyof typeof limits], prefix=model===portfolioChatModel?'GENERATION_':'EMBEDDING_';
  const limit={minute:lowerLimit(prefix+'RPM',base.minute),input:lowerLimit(prefix+'TPM',base.input),
    day:lowerLimit(prefix+'RPD',base.day),workspace:lowerLimit(prefix+'WORKSPACE_RPD',base.workspace)};
  // Reserve a conservative upper bound against the provider's input token limit.
  const budget=Buffer.byteLength(body,'utf8')+128;
  if(budget>limit.input) throw limited('This request exceeds the portfolio Gemini input allowance.',0);
  return transaction(async db=>{
    await lock(db);
    const moment=(await first<{now:Date;day:Date;next:Date;eligible:boolean}>(db,`select statement_timestamp() now,
      date_trunc('day',statement_timestamp() at time zone 'America/Los_Angeles') at time zone 'America/Los_Angeles' as day,
      (date_trunc('day',statement_timestamp() at time zone 'America/Los_Angeles')+interval '1 day') at time zone 'America/Los_Angeles' as next,
      portfolio_ai_eligible($1) eligible`,[w]))!;
    if(!moment.eligible) throw new ProviderRequestError('PROVIDER_RESPONSE','Start a new eligible portfolio demo to use Gemini.',false);
    const now=moment.now.getTime();
    const state=await first<Circuit>(db,'select * from gemini_circuits where model=$1',[model]);
    const pause=state?.pause_until?.getTime()??0, open=state?.open_until?.getTime()??0;
    if(pause>now) throw limited('Gemini asked the demo to pause. Try again after the waiting period.',pause-now,true);
    if(open>now) throw new ProviderRequestError('PROVIDER_UNAVAILABLE','Gemini is temporarily unavailable. Try again after the waiting period.',true,open-now);
    const counts=(await first<{active:number;day:number;workspace:number;minute:number;input:number;oldest:Date|null}>(db,`select
      count(*) filter(where lease_until>$3)::int as active,
      count(*) filter(where model=$1 and reserved_at>=$4)::int as day,
      count(*) filter(where model=$1 and reserved_at>=$4 and workspace_id=$2)::int as workspace,
      count(*) filter(where model=$1 and reserved_at>$5)::int as minute,
      coalesce(sum(input_budget) filter(where model=$1 and reserved_at>$5),0)::int as input,
      min(reserved_at) filter(where model=$1 and reserved_at>$5) as oldest
      from gemini_attempts where reserved_at>=least($4::timestamptz,$5::timestamptz) or lease_until>$3`,
      [model,w,moment.now,moment.day,new Date(now-60_000)]))!;
    if(counts.workspace>=limit.workspace) throw limited('This workspace has used its daily Gemini allowance.',moment.next.getTime()-now);
    if(counts.day>=limit.day) throw limited('The portfolio has used its shared daily Gemini allowance.',moment.next.getTime()-now);
    if(counts.minute>=limit.minute||counts.input+budget>limit.input)
      throw limited('The shared Gemini minute allowance is busy. Try again shortly.',Math.max(500,(counts.oldest?.getTime()??now)+60_000-now),true);
    if(counts.active>=1) return null;
    await db.query("delete from gemini_attempts where reserved_at<$1::timestamptz-interval '48 hours'",[moment.now]);
    const id=randomUUID();
    await db.query(`insert into gemini_attempts(id,workspace_id,model,reserved_at,input_budget,lease_until)
      values($1,$2,$3,$4,$5,$4::timestamptz+interval '45 seconds')`,[id,w,model,moment.now,budget]);
    return {id,model,probe:open>0};
  },undefined,meterPool);
}

export async function releasePortfolioGemini(permit:Permit,outcome:ProviderOutcome,retryAfterMs:number) {
  await transaction(async db=>{
    await lock(db);
    const lease=await db.query('update gemini_attempts set lease_until=null where id=$1 and lease_until>clock_timestamp()',[permit.id]);
    if(!lease.rowCount||outcome==='aborted') return;
    const state=await first<Circuit>(db,'select * from gemini_circuits where model=$1',[permit.model]);
    const {now}=(await first<{now:Date}>(db,'select clock_timestamp() now'))!;
    let since=state?.first_failure_at??null, failures=state?.failures??0, open=state?.open_until??null;
    const hint=outcome==='rate'?Math.max(1000,retryAfterMs):retryAfterMs;
    const pause=Math.max(state?.pause_until?.getTime()??0, hint>0?now.getTime()+hint:0);
    if(outcome==='reachable'&&(!open||permit.probe)) {
      since=null;failures=0;open=null;
    }
    if(outcome==='transient'&&(!open||permit.probe)) {
      if(!since||now.getTime()-since.getTime()>60_000) { since=now;failures=0; }
      if(++failures>=3||permit.probe) open=new Date(now.getTime()+30_000);
    }
    await db.query(`insert into gemini_circuits(model,open_until,pause_until,first_failure_at,failures)
      values($1,$2,$3,$4,$5) on conflict (model) do update set open_until=excluded.open_until,
      pause_until=excluded.pause_until,first_failure_at=excluded.first_failure_at,failures=excluded.failures`,
      [permit.model,open,pause?new Date(pause):null,since,failures]);
  },undefined,meterPool);
}
