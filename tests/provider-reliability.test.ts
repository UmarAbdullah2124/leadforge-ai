import { afterEach,expect,it,vi } from 'vitest';
import { embedKnowledge,knowledgeQuery } from '../apps/api/src/knowledge';
import { geminiChatEndpoint,geminiEmbeddingEndpoint,providerRetryDelay,ProviderRequestError } from '../apps/api/src/provider-json';
import { requestProviderJson,withSingleProviderAttempt } from '../apps/api/src/provider-request';

const {acquire,release}=vi.hoisted(()=>({acquire:vi.fn(),release:vi.fn(async()=>undefined)}));
vi.mock('../apps/api/src/provider-coordination',()=>({
  acquireGeminiPermit:acquire,releaseGeminiPermit:release,
}));
const permit={token:'permit'};
const input={url:geminiChatEndpoint,key:'synthetic-key',model:'fixture',body:{},maxBytes:4000,timeoutMs:5000,operation:'test'};

afterEach(()=>{
  acquire.mockReset();
  release.mockClear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('backs off after an HTTP 503 and retries with a fresh permit',async()=>{
  acquire.mockResolvedValue({kind:'allowed',permit});
  const fetchMock=vi.fn().mockResolvedValueOnce(new Response(null,{status:503})).mockResolvedValueOnce(Response.json({ok:true}));
  vi.stubGlobal('fetch',fetchMock);
  await expect(requestProviderJson(input)).resolves.toEqual({ok:true});
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(release.mock.calls).toEqual([[permit,'transient',0],[permit,'reachable',0]]);
});

it('honors Retry-After without waiting beyond the operation budget',async()=>{
  acquire.mockResolvedValue({kind:'allowed',permit});
  const hint=new Date(Date.now()+45000).toUTCString();
  const fetchMock=vi.fn().mockResolvedValueOnce(new Response(null,{status:429,headers:{'Retry-After':hint}}));
  vi.stubGlobal('fetch',fetchMock);
  await expect(requestProviderJson(input)).rejects.toMatchObject({code:'PROVIDER_RATE_LIMIT'});
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(release.mock.calls).toEqual([[permit,'rate',expect.any(Number)]]);
  expect(Number(release.mock.calls.at(0)?.at(2))).toBeGreaterThanOrEqual(44000);
});

it('returns terminal provider responses without retrying and redacts the upstream body',async()=>{
  acquire.mockResolvedValue({kind:'allowed',permit});
  const fetchMock=vi.fn().mockResolvedValueOnce(new Response('confidential data',{status:403}));
  vi.stubGlobal('fetch',fetchMock);
  await expect(requestProviderJson(input)).rejects.toMatchObject({code:'PROVIDER_RESPONSE',retryable:false,upstreamStatus:403});
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(release.mock.calls).toEqual([[permit,'reachable',0]]);
});

it('lets the background worker own retries and classifies a per-attempt deadline',async()=>{
  acquire.mockResolvedValue({kind:'allowed',permit});
  const fetchMock=vi.fn((_url:unknown,init:RequestInit)=>new Promise<Response>((_resolve,reject)=>{
    init.signal?.addEventListener('abort',()=>reject(init.signal?.reason),{once:true});
  }));
  vi.stubGlobal('fetch',fetchMock);
  await expect(withSingleProviderAttempt(()=>requestProviderJson({...input,timeoutMs:25})))
    .rejects.toMatchObject({code:'PROVIDER_TIMEOUT',retryable:true});
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(release.mock.calls).toEqual([[permit,'transient',0]]);
});

it('retries a failed live embedding with the same version and keeps keyword search during an outage',async()=>{
  acquire.mockResolvedValue({kind:'allowed',permit});
  vi.stubEnv('EMBEDDING_API_URL',geminiEmbeddingEndpoint);
  vi.stubEnv('EMBEDDING_API_KEY','embedding-fixture');
  vi.stubEnv('EMBEDDING_MODEL','gemini-embedding-001');
  vi.stubEnv('EMBEDDING_PROVIDER','live');
  vi.stubEnv('EMBEDDING_VERSION','fixture');
  const vector=Array(384).fill(.25);
  const fetchMock=vi.fn().mockRejectedValueOnce(new TypeError('fetch failed',{cause:{code:'ECONNRESET'}}))
    .mockResolvedValueOnce(Response.json({data:[{embedding:vector}]}));
  vi.stubGlobal('fetch',fetchMock);
  await expect(embedKnowledge(['Thistle'])).resolves.toEqual([vector]);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(acquire).toHaveBeenCalledWith(geminiEmbeddingEndpoint,'embedding-fixture','gemini-embedding-001');
  acquire.mockResolvedValue({kind:'circuit',waitMs:30000});
  await expect(knowledgeQuery('Thistle maintenance')).resolves.toEqual({
    keywords:'thistle | maintenance',model:null,vector:null,warning:'Semantic search is temporarily unavailable. Showing keyword matches.',
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('bounds jitter and keeps the full provider retry hint',()=>{
  const short=new ProviderRequestError('PROVIDER_UNAVAILABLE','temporary',true);
  expect(providerRetryDelay(2,short)).toBeGreaterThanOrEqual(2000);
  expect(providerRetryDelay(2,short)).toBeLessThanOrEqual(2500);
  expect(providerRetryDelay(100,short)).toBeLessThanOrEqual(10000);
  const hint=new ProviderRequestError('PROVIDER_UNAVAILABLE','temporary',true,40000);
  expect(providerRetryDelay(3,hint)).toBe(40000);
});
