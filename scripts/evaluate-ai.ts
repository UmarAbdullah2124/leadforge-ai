import 'dotenv/config';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { qualificationSchema,type Lead,type ReplyAnalysis } from '@leadforge/shared';
import { extractReply,qualify } from '../apps/worker/src/providers';
import { optOutQuote } from '../apps/api/src/domain';
import { geminiChatEndpoint,ProviderRequestError } from '../apps/api/src/provider-json';
import { closeProviderCoordination } from '../apps/api/src/provider-coordination';
import { observeProviderAttempts } from '../apps/api/src/provider-request';
import dataset from '../docs/leadforge/fixtures/reply-evaluation.json';
import holdout from '../docs/leadforge/fixtures/reply-evaluation-holdout.json';

const live=process.argv.includes('--live');
const heldOut=process.argv.includes('--holdout');
const representative=process.argv.includes('--representative');
const retryPath=process.argv.find(arg=>arg.startsWith('--retry-report='))?.slice('--retry-report='.length);
if(representative&&(!live||!heldOut||retryPath)) throw new Error('--representative requires --live --holdout.');
const representativeIds=new Set(['H01','H08','H13','H20','H22','H26','H29','H31']);
const datasetCases=z.array(z.strictObject({id:z.string(),group:z.string(),reply:z.string(),
  budget:z.tuple([z.number(),z.string().nullable()]).optional(),requirements:z.string().optional(),
  timeline:z.string().optional(),objections:z.string().optional(),optOut:z.boolean().optional()})).min(30).parse(heldOut?holdout:dataset);
const cases=representative?datasetCases.filter(item=>representativeIds.has(item.id)):datasetCases;
type Case=typeof cases[number];
const schema=z.strictObject({requirements:z.string().nullable(),budget:z.object({amount:z.number(),currency:z.string().nullable(),
  quote:z.string()}).nullable(),timeline:z.string().nullable(),objections:z.string().nullable(),provider:z.string()});

const compare=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const failures:{id:string;field:string;expected:unknown;observed:unknown}[]=[];
const totals={valid:0,qualificationValid:0,qualifiedGrounded:0,qualificationQuotes:0,qualificationSupportedQuotes:0,
  exact:0,fields:0,tp:0,predicted:0,labeled:0,supportedQuotes:0,quotes:0,optOut:0,explicit:0,explicitCorrect:0};

async function scoreReply(item:Case) {
  const result=await extractReply(item.reply);
  schema.parse(result);
  totals.valid++;
  const prediction={requirements:result.requirements,timeline:result.timeline,objections:result.objections,
    budget:result.budget?[result.budget.amount,result.budget.currency]:null};
  for(const field of ['requirements','timeline','objections','budget'] as const) {
    const expected=item[field]??null;
    const equal=compare(prediction[field],expected);
    totals.fields++;
    totals.exact+=Number(equal);
    totals.labeled+=Number(expected!==null);
    totals.predicted+=Number(prediction[field]!==null);
    totals.tp+=Number(equal&&expected!==null);
    if(!equal) failures.push({id:item.id,field,expected,observed:prediction[field]});
  }
  if(item.group==='explicit') {
    totals.explicit++;
    if(compare(prediction.budget,item.budget)) totals.explicitCorrect++;
  }
  for(const claim of [result.requirements,result.timeline,result.objections,result.budget?.quote].filter(Boolean)) {
    totals.quotes++;
    if(item.reply.includes(claim!)) totals.supportedQuotes++;
  }
}

async function scoreQualification(item:Case) {
  const result=await qualify({lead:{brief:item.reply,brief_ref:'Synthetic reply',email:'fixture@example.test',confirmed:{}} as Lead,activities:[],demo:false});
  const {evidence}=qualificationSchema.parse(result);
  totals.qualificationValid++;
  const quotes=evidence.filter(ref=>ref!==null);
  const supported=quotes.filter(ref=>ref.source==='Synthetic reply'&&item.reply.includes(ref.excerpt)).length;
  totals.qualificationQuotes+=quotes.length;
  totals.qualificationSupportedQuotes+=supported;
  if(supported===quotes.length) totals.qualifiedGrounded++;
}

for(const item of cases) {
  const opted=!!optOutQuote(item.reply);
  if(opted===!!item.optOut) totals.optOut++;
  else failures.push({id:item.id,field:'optOut',expected:!!item.optOut,observed:opted});
}
const name=heldOut?'week-12 holdout':'week-11 regression';

function latency(values:number[]) {
  const sorted=[...values].sort((a,b)=>a-b);
  const percentile=(p:number)=>sorted[Math.ceil(p*sorted.length)-1]??null;
  return {count:sorted.length,p50Ms:percentile(.50),p95Ms:percentile(.95),maxMs:sorted.at(-1)??null};
}

async function runLive() {
  if(process.env.AI_PROVIDER!=='live'||!process.env.AI_API_KEY||!process.env.AI_MODEL||
    process.env.AI_API_URL!==geminiChatEndpoint) {
    throw new Error('Set up the local Gemini provider before running the live evaluation.');
  }
  const batchSize=4;
  const minStartIntervalMs=representative?10000:6500;
  const batchPauseMs=3000;
  let previousStart=0;
  let attempted=0;
  let quota:{operation:string;id:string;retryAfterSeconds?:number}|undefined;
  let consecutiveFailures=0;
  let stoppedForAvailability=false;
  const timings={
    reply:{attempted:[] as number[],valid:[] as number[]},
    qualification:{attempted:[] as number[],valid:[] as number[]},
  };
  const errors:{operation:string;id:string;code:string}[]=[];
  const operations:{operation:string;id:string;valid:boolean;elapsedMs:number}[]=[];
  const upstream:{operation:string;id:string;attempt:number;status?:number;error?:string;transportCode?:string;elapsedMs:number;queueMs:number}[]=[];
  const plan=[['reply',scoreReply],['qualification',scoreQualification]] as const;
  let retryCases:Map<string,Set<string>>|undefined;
  if(retryPath) {
    const prefix='{"provider":"Gemini"';
    const latest=readFileSync(retryPath,'utf8').split(/\r?\n/).findLast(line=>line.startsWith(prefix));
    const report=z.object({dataset:z.string(),model:z.string(),quota:z.unknown().optional(),
      errors:z.array(z.object({operation:z.enum(['reply','qualification']),id:z.string(),code:z.string()})),
    }).parse(latest?JSON.parse(latest):null);
    if(report.quota||report.dataset!==name||report.model!==process.env.AI_MODEL) {
      throw new Error('Retry requires a matching completed report without a provider quota stop.');
    }
    const transient=new Set(['500','502','503','504','TimeoutError','AbortError','TypeError','PROVIDER_TIMEOUT','PROVIDER_CONNECTION','PROVIDER_UNAVAILABLE','PROVIDER_BUSY']);
    retryCases=new Map(plan.map(([operation])=>[operation,new Set(report.errors
      .filter(item=>item.operation===operation&&transient.has(item.code)).slice(0,batchSize).map(item=>item.id))]));
  }
  for(const [operation,score] of plan) {
    const selected=retryCases?.get(operation);
    for(const item of selected?cases.filter(item=>selected.has(item.id)):cases) {
      if(previousStart) await delay(Math.max(0,previousStart+minStartIntervalMs-performance.now()));
      previousStart=performance.now();
      attempted++;
      let valid=false;
      try {
        await observeProviderAttempts(detail=>upstream.push({operation,id:item.id,attempt:detail.attempt,status:detail.http_status,
          error:detail.error,transportCode:detail.transport_code,elapsedMs:detail.elapsed_ms,queueMs:detail.queue_ms}),()=>score(item));
        valid=true;
        consecutiveFailures=0;
      } catch(error) {
        if(error instanceof ProviderRequestError&&error.code==='PROVIDER_RATE_LIMIT')
          quota={operation,id:item.id,retryAfterSeconds:Math.ceil(error.retryAfterMs/1000)};
        const code=quota?'429':error instanceof ProviderRequestError?error.code:error instanceof z.ZodError?'schema':'unknown';
        errors.push({operation,id:item.id,code});
        consecutiveFailures=error instanceof ProviderRequestError&&error.retryable?consecutiveFailures+1:0;
        stoppedForAvailability=representative&&consecutiveFailures>=3;
      }
      const elapsed=Math.round(performance.now()-previousStart);
      timings[operation].attempted.push(elapsed);
      if(valid) timings[operation].valid.push(elapsed);
      operations.push({operation,id:item.id,valid,elapsedMs:elapsed});
      if(quota||stoppedForAvailability) break;
      if(attempted%batchSize===0) {
        console.log(JSON.stringify({progress:true,operation,attempted,errors:errors.length}));
        await delay(batchPauseMs);
      }
    }
    if(quota||stoppedForAvailability) break;
  }
  console.log(JSON.stringify({provider:'Gemini',model:process.env.AI_MODEL,dataset:name,cases:cases.length,attempted,
    mode:representative?'representative':retryPath?'retry':'first pass',
    batchSize,minStartIntervalMs,batchPauseMs,totals,failures,errors,operations,upstream,quota,stoppedForAvailability,latency:{
      reply:{attempted:latency(timings.reply.attempted),valid:latency(timings.reply.valid)},
      qualification:{attempted:latency(timings.qualification.attempted),valid:latency(timings.qualification.valid)},
    },
  }));
}

async function runSampleAndMocked() {
  process.env.AI_PROVIDER='sample';
  for(const item of cases) {
    await scoreReply(item);
    await scoreQualification(item);
  }
  assert.equal(totals.valid,cases.length,'Sample reply output must be valid');
  assert.equal(totals.supportedQuotes,totals.quotes,'Every quote must be present in the original');
  console.log(JSON.stringify({provider:'sample',dataset:name,cases:cases.length,totals,failures},null,2));

  process.env.AI_PROVIDER='live';
  process.env.AI_API_URL='https://mock.invalid/v1/chat/completions';
  process.env.AI_API_KEY='mock-credential';
  process.env.AI_MODEL='mock-model';
  const fixture='We need a portal. Our budget is USD 400.';
  let mock:unknown;
  globalThis.fetch=async()=>Response.json({choices:[{message:{content:JSON.stringify(mock)}}]});
  mock={requirements:'We need a portal.',budget:'Our budget is USD 400.',objections:null,timeline:null};
  assert.equal((await extractReply(fixture)).budget?.amount,400);
  mock={requirements:'Invented capability',budget:'Our budget is USD 950.',objections:null,timeline:null};
  const unsupported:ReplyAnalysis=await extractReply(fixture);
  assert.equal(unsupported.requirements,null);
  assert.equal(unsupported.budget,null);
  mock={requirements:555,budget:null,timeline:null,objections:null};
  await assert.rejects(extractReply(fixture),{code:'PROVIDER_RESPONSE'});
  console.log(JSON.stringify({provider:'mocked',passed:3,cases:['grounded extraction','fabricated evidence removed','invalid shape rejected'],
    live:'not run'}));
}

if(live) {
  try {await runLive();}
  finally {closeProviderCoordination();}
}
else await runSampleAndMocked();
