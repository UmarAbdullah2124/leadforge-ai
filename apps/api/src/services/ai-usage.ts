import { AsyncLocalStorage } from 'node:async_hooks';
import { first,meterPool,transaction } from '../db';
import { ApiError } from '../domain';
import { logEvent } from '../telemetry';

type Kind='qualify'|'draft'|'reply_extract'|'assistant'|'embedding';
export interface UsageContext {w:string;actor?:string;reference?:string}
interface Meter {context:UsageContext;input:number;output:number;measured:boolean;estimated:boolean}
const usage=new AsyncLocalStorage<Meter>();
export const currentAiContext=()=>usage.getStore()?.context;

export function noteProviderUsage(raw:unknown,input:string,output:string) {
  const meter=usage.getStore();
  if(!meter) return;
  const counts=raw&&typeof raw==='object'?raw as Record<string,unknown>:{};
  const count=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=10_000_000?value:null;
  const prompt=count(counts.prompt_tokens);
  const completion=count(counts.completion_tokens)??(output===''?0:null);
  if(prompt===null||completion===null) meter.estimated=true;
  meter.measured=true;
  meter.input+=prompt??Math.ceil(input.length/4);
  meter.output+=completion??Math.ceil(output.length/4);
}

function usd(kind:Kind,meter:Meter) {
  const raw=kind==='embedding'?process.env.EMBEDDING_INPUT_USD_PER_MILLION:process.env.AI_INPUT_USD_PER_MILLION;
  const output=kind==='embedding'?'0':process.env.AI_OUTPUT_USD_PER_MILLION;
  if(!raw?.trim()||!output?.trim()||[raw,output].some(v=>!Number.isFinite(Number(v))||Number(v)<0||Number(v)>10000)) return null;
  return (meter.input*Number(raw)+meter.output*Number(output))/1_000_000;
}

export async function trackAi<T>(ctx:UsageContext,kind:Kind,run:()=>Promise<T>,embedding?:{mode:'sample'|'live';model:string}) {
  const mode=embedding?.mode??(process.env.AI_PROVIDER==='live'?'live':'sample');
  const model=(embedding?.model??(mode==='live'?process.env.AI_MODEL||'unconfigured':'local-sample-v1')).slice(0,160);
  const receipt=await transaction(db=>first<{id:string|null}>(db,
    'select reserve_ai_request($1,$2,$3,$4,$5) id',[ctx.w,kind,mode,model,ctx.reference??null]),ctx.actor,meterPool);
  if(!receipt?.id) throw new ApiError(429,'AI_QUOTA','The workspace hourly AI allowance has been reached. Try again later or continue manually.');
  const meter:Meter={context:ctx,input:0,output:0,measured:false,estimated:false};
  const start=performance.now();
  let status='failed';
  try {
    const value=await usage.run(meter,run);
    status='complete';
    return value;
  } finally {
    const source=mode==='sample'?'sample':!meter.measured?'unavailable':meter.estimated?'estimated':'actual';
    const latency=Math.round(performance.now()-start);
    try {
      await transaction(db=>db.query(`update ai_requests set status=$3,usage_source=$4,input_tokens=$5,output_tokens=$6,
        latency_ms=$7,estimated_cost_usd=$8 where workspace_id=$1 and id=$2`,[ctx.w,receipt.id,status,source,
        meter.measured?meter.input:null,meter.measured?meter.output:null,latency,meter.measured&&mode==='live'?usd(kind,meter):null]),ctx.actor,meterPool);
    } catch {
      logEvent('ai_usage_save_failed',{workspace_id:ctx.w,operation:kind});
    }
  }
}
