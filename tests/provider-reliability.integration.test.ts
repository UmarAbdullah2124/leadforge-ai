import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { afterAll,expect,it } from 'vitest';
import { acquireGeminiPermit,closeProviderCoordination,releaseGeminiPermit } from '../apps/api/src/provider-coordination';
import { geminiChatEndpoint,geminiEmbeddingEndpoint } from '../apps/api/src/provider-json';

afterAll(closeProviderCoordination);

it('shares slots across Gemini embeddings and text generation, while preserving independent credentials',async()=>{
  const key=randomUUID();
  const limit=Number(process.env.GEMINI_MAX_CONCURRENT??2);
  const concurrency=Number.isInteger(limit)&&limit>=1&&limit<=4?limit:2;
  const permits=await Promise.all(Array.from({length:concurrency},()=>acquireGeminiPermit(geminiChatEndpoint,key,'text')));
  expect(permits.every(permit=>permit.kind==='allowed')).toBe(true);
  try {
    expect(await acquireGeminiPermit(geminiEmbeddingEndpoint,key,'embedding')).toMatchObject({kind:'busy'});
    const other=await acquireGeminiPermit(geminiEmbeddingEndpoint,randomUUID(),'embedding');
    expect(other.kind).toBe('allowed');
    if(other.kind==='allowed') await releaseGeminiPermit(other.permit,'reachable',0);
  } finally {
    await Promise.all(permits.map(item=>item.kind==='allowed'?releaseGeminiPermit(item.permit,'reachable',0):undefined));
  }
});

it('opens the circuit after three transient failures and lets one probe recover it',async()=>{
  const key=randomUUID();
  const acquire=()=>acquireGeminiPermit(geminiChatEndpoint,key,'text');
  let circuit='';
  for(let i=0;i<3;i++) {
    const permit=await acquire();
    if(permit.kind!=='allowed') throw new Error('Expected a Gemini permit.');
    circuit=permit.permit.circuit;
    await releaseGeminiPermit(permit.permit,'transient',0);
  }
  expect(await acquire()).toMatchObject({kind:'circuit',waitMs:expect.any(Number)});
  const redis=new Redis(process.env.REDIS_URL||'redis://127.0.0.1:56379');
  try {
    await redis.hset(circuit,'opened','1');
    const probes=await Promise.all([acquire(),acquire()]);
    expect(probes.map(item=>item.kind).sort()).toEqual(['allowed','circuit']);
    const probe=probes.find(item=>item.kind==='allowed');
    if(probe) await releaseGeminiPermit(probe.permit,'reachable',0);
    const resumed=await acquire();
    expect(resumed.kind).toBe('allowed');
    if(resumed.kind==='allowed') await releaseGeminiPermit(resumed.permit,'reachable',0);
  } finally {
    await redis.del(circuit);
    redis.disconnect();
  }
});

it('persists provider Retry-After beyond a client process and keeps the circuit scoped to the model endpoint',async()=>{
  const key=randomUUID();
  const permit=await acquireGeminiPermit(geminiEmbeddingEndpoint,key,'embedding');
  if(permit.kind!=='allowed') throw new Error('Expected a Gemini permit.');
  await releaseGeminiPermit(permit.permit,'rate',45000);
  closeProviderCoordination();
  const paused=await acquireGeminiPermit(geminiEmbeddingEndpoint,key,'embedding');
  expect(paused.kind).toBe('cooldown');
  if(paused.kind==='cooldown') expect(paused.waitMs).toBeGreaterThan(40000);
  const independent=await acquireGeminiPermit(geminiChatEndpoint,key,'text');
  expect(independent.kind).toBe('allowed');
  if(independent.kind==='allowed') await releaseGeminiPermit(independent.permit,'reachable',0);
});
