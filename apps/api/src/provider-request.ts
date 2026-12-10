import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { acquireGeminiPermit,releaseGeminiPermit,type ProviderOutcome } from './provider-coordination';
import {
  boundedProviderJson,geminiChatEndpoint,geminiEmbeddingEndpoint,ProviderRequestError,
  providerRetryDelay,rejectProviderResponse
} from './provider-json';
import { errorCode,logEvent } from './telemetry';
import { portfolioGemini } from './demo';
import { currentAiContext } from './services/ai-usage';
import { acquirePortfolioGemini,releasePortfolioGemini } from './services/portfolio-gemini-quota';

type Attempt={attempt:number;operation:string;http_status?:number;error?:string;transport_code?:string;queue_ms:number;elapsed_ms:number};
const attemptObserver=new AsyncLocalStorage<(attempt:Attempt)=>void>();
const singleAttempt=new AsyncLocalStorage<boolean>();

export function observeProviderAttempts<T>(sink:(attempt:Attempt)=>void,run:()=>Promise<T>) {
  return attemptObserver.run(sink,run);
}

export function withSingleProviderAttempt<T>(run:()=>Promise<T>) {
  return singleAttempt.run(true,run);
}

async function geminiPermit(url:string,key:string,model:string,body:string,signal:AbortSignal) {
  const deadline=performance.now()+2500;
  for(;;) {
    signal.throwIfAborted();
    let waitMs=220;
    try {
      if(portfolioGemini) {
        const permit=await acquirePortfolioGemini(currentAiContext()?.w,model,body);
        if(permit) return (outcome:ProviderOutcome,hint:number)=>releasePortfolioGemini(permit,outcome,hint);
      } else {
        const result=await acquireGeminiPermit(url,key,model);
        if(result.kind==='allowed') return (outcome:ProviderOutcome,hint:number)=>releaseGeminiPermit(result.permit,outcome,hint);
        waitMs=result.waitMs;
        if(result.kind==='cooldown')
          throw new ProviderRequestError('PROVIDER_RATE_LIMIT','The AI provider requested a pause. Try again after the waiting period.',true,waitMs);
        if(result.kind==='circuit')
          throw new ProviderRequestError('PROVIDER_UNAVAILABLE','The AI provider is temporarily unavailable. Try again after the waiting period.',true,waitMs);
      }
    } catch(error) {
      if(error instanceof ProviderRequestError) throw error;
      logEvent('ai_provider_coordination_error',{provider:'gemini',code:errorCode(error)});
      throw new ProviderRequestError('PROVIDER_UNAVAILABLE','AI request coordination is temporarily unavailable. Try again later.',true,2000);
    }
    if(performance.now()+waitMs>=deadline)
      throw new ProviderRequestError('PROVIDER_BUSY','The AI provider queue is busy. Try again shortly.',true,1000);
    await sleep(waitMs,undefined,{signal});
  }
}

function transportCode(error:unknown) {
  if(!(error instanceof Error)||typeof error.cause!=='object'||!error.cause||!('code' in error.cause)) return;
  const code=error.cause.code;
  if(typeof code==='string'&&/^[A-Z][A-Z0-9_]{1,30}$/.test(code)) return code;
}

type ProviderRequest={url:string;key:string;model:string;body:unknown;maxBytes:number;
  timeoutMs:number;signal?:AbortSignal;operation:string};

async function providerAttempt(input:ProviderRequest,gemini:boolean,attempt:number,budgetSignal:AbortSignal,remaining:number) {
  const start=performance.now();
  const body=JSON.stringify(input.body);
  const release=gemini?await geminiPermit(input.url,input.key,input.model,body,budgetSignal):undefined;
  const started=performance.now();
  const attemptSignal=AbortSignal.timeout(Math.max(1,Math.trunc(Math.min(input.timeoutMs,remaining-(started-start)))));
  const signal=AbortSignal.any([attemptSignal,budgetSignal]);
  let outcome:ProviderOutcome='reachable';
  let failure:ProviderRequestError|undefined;
  let httpStatus:number|undefined;
  try {
    signal.throwIfAborted();
    const response=await fetch(input.url,{method:'POST',headers:{Authorization:'Bearer '+input.key,'Content-Type':'application/json'},
      body,redirect:'error',signal});
    httpStatus=response.status;
    if(!response.ok) await rejectProviderResponse(response);
    return await boundedProviderJson(response,input.maxBytes);
  } catch(error) {
    if(input.signal?.aborted) {
      outcome='aborted';
      throw error;
    }
    failure=error instanceof ProviderRequestError?error:signal.aborted
      ?new ProviderRequestError('PROVIDER_TIMEOUT','The AI provider timed out. Try again later.',true)
      :new ProviderRequestError('PROVIDER_CONNECTION','The AI provider connection failed. Try again later.',true,0,undefined,transportCode(error));
    outcome=failure.code==='PROVIDER_RATE_LIMIT'?'rate':failure.retryable?'transient':'reachable';
    throw failure;
  } finally {
    if(release) {
      const details:Attempt={attempt,operation:input.operation,http_status:httpStatus,error:failure?.code,
        transport_code:failure?.transportCode,queue_ms:Math.round(started-start),elapsed_ms:Math.round(performance.now()-started)};
      logEvent('ai_provider_attempt',{provider:'gemini',...details});
      attemptObserver.getStore()?.(details);
      await release(outcome,failure?.retryAfterMs??0)
        .catch(()=>logEvent('ai_provider_coordination_error',{provider:'gemini',operation:input.operation}));
    }
  }
}

export async function requestProviderJson(input:ProviderRequest):Promise<unknown> {
  const gemini=input.url===geminiChatEndpoint||input.url===geminiEmbeddingEndpoint;
  const budget=gemini?26000:input.timeoutMs;
  const expires=performance.now()+budget;
  const deadline=AbortSignal.timeout(budget);
  const signal=input.signal?AbortSignal.any([input.signal,deadline]):deadline;
  const maxAttempts=gemini&&!singleAttempt.getStore()?2:1;
  for(let attempt=1;;attempt++) {
    try {
      return await providerAttempt(input,gemini,attempt,signal,expires-performance.now());
    } catch(error) {
      if(input.signal?.aborted) throw error;
      if(deadline.aborted&&!(error instanceof ProviderRequestError))
        throw new ProviderRequestError('PROVIDER_TIMEOUT','The AI provider timed out. Try again later.',true);
      if(gemini&&error instanceof ProviderRequestError)
        logEvent('ai_provider_failure',{provider:'gemini',operation:input.operation,attempt,error:error.code,
          http_status:error.upstreamStatus,retry_after_ms:error.retryAfterMs});
      if(!(error instanceof ProviderRequestError)||!error.retryable||attempt>=maxAttempts) throw error;
      const delay=providerRetryDelay(attempt,error);
      if(performance.now()+delay+1500>expires) throw error;
      try {await sleep(delay,undefined,{signal});}
      catch {throw error;}
    }
  }
}
