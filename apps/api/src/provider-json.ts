export const geminiChatEndpoint = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
export const geminiEmbeddingEndpoint = 'https://generativelanguage.googleapis.com/v1beta/openai/embeddings';

export type ProviderFailureCode='PROVIDER_RATE_LIMIT'|'PROVIDER_BUSY'|'PROVIDER_UNAVAILABLE'|
  'PROVIDER_TIMEOUT'|'PROVIDER_CONNECTION'|'PROVIDER_RESPONSE';

export class ProviderRequestError extends Error {
  constructor(readonly code:ProviderFailureCode,message:string,readonly retryable:boolean,
    readonly retryAfterMs=0,readonly upstreamStatus?:number,readonly transportCode?:string) {
    super(message);
  }

  get status() {
    switch(this.code) {
      case 'PROVIDER_RATE_LIMIT':return 429;
      case 'PROVIDER_TIMEOUT':return 504;
      case 'PROVIDER_RESPONSE':return 502;
      default:return 503;
    }
  }
}

export class ProviderRateLimitError extends ProviderRequestError {
  constructor(readonly retryAfterSeconds?: number) {
    super('PROVIDER_RATE_LIMIT','The AI provider rate limit was reached. Try again later.',true,
      (retryAfterSeconds??30)*1000,429);
  }
}

export function invalidProviderResponse(message='The AI provider returned an invalid response.') {
  return new ProviderRequestError('PROVIDER_RESPONSE',message,false);
}

export function providerRetryDelay(attempt:number,error:ProviderRequestError) {
  const base=Math.min(8000,1000*2**Math.max(0,attempt-1));
  return Math.max(error.retryAfterMs,Math.round(base*(1+Math.random()/4)));
}

export async function rejectProviderResponse(response: Response) {
  const retryAfter=response.headers.get('retry-after');
  await response.body?.cancel().catch(()=>undefined);
  const seconds = retryAfter && /^\d{1,9}$/.test(retryAfter) ? Number(retryAfter)
    : retryAfter ? Math.ceil((Date.parse(retryAfter) - Date.now()) / 1000) : NaN;
  const hint=Number.isFinite(seconds)?Math.max(0,seconds):undefined;
  if(response.status===429) throw new ProviderRateLimitError(hint);
  const transient=[408,500,502,503,504].includes(response.status);
  throw new ProviderRequestError(transient?'PROVIDER_UNAVAILABLE':'PROVIDER_RESPONSE',
    transient?'The AI provider is temporarily unavailable. Try again later.':'The AI provider rejected this request.',
    transient,(hint??0)*1000,response.status);
}

export async function boundedProviderJson(response:Response,maxBytes:number):Promise<unknown> {
  if(!response.body) throw invalidProviderResponse();
  if(Number(response.headers.get('content-length'))>maxBytes) {
    await response.body.cancel();
    throw invalidProviderResponse('The AI provider response exceeded its size limit.');
  }
  const reader=response.body.getReader();
  const chunks:Uint8Array[]=[];
  let bytes=0;
  try {
    for(;;) {
      const {value,done}=await reader.read();
      if(done) break;
      bytes+=value.byteLength;
      if(bytes>maxBytes) throw invalidProviderResponse('The AI provider response exceeded its size limit.');
      chunks.push(value);
    }
    try {return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;}
    catch {throw invalidProviderResponse();}
  } finally {await reader.cancel().catch(()=>undefined);}
}
