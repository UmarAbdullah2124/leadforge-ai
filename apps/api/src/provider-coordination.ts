import { createHash,randomUUID } from 'node:crypto';
import Redis from 'ioredis';

// Redis TIME keeps leases and cooldowns consistent across the API and workers.
const acquireScript=`
local t = redis.call('TIME')
local now = t[1]*1000 + math.floor(t[2]/1000)
local pause = tonumber(redis.call('HGET',KEYS[2],'pause') or '0')
if pause > now then return {redis.call('HGET',KEYS[2],'pauseKind') or 'cooldown',pause-now} end
local opened = tonumber(redis.call('HGET',KEYS[2],'opened') or '0')
if opened > now then return {'circuit',opened-now} end
local probe = tonumber(redis.call('HGET',KEYS[2],'probeUntil') or '0')
if probe > now then return {'circuit',1000} end
redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now)
if redis.call('ZCARD',KEYS[1]) >= tonumber(ARGV[1]) then return {'busy',250} end
redis.call('ZADD',KEYS[1],now+60000,ARGV[2])
redis.call('PEXPIRE',KEYS[1],60000)
if opened > 0 then
  redis.call('HSET',KEYS[2],'probe',ARGV[2],'probeUntil',now+60000)
  redis.call('PEXPIRE',KEYS[2],150000)
end
return {'allowed',0}
`;

const releaseScript=`
if redis.call('ZREM',KEYS[1],ARGV[1]) == 0 then return end
local t = redis.call('TIME')
local now = t[1]*1000 + math.floor(t[2]/1000)
local opened = tonumber(redis.call('HGET',KEYS[2],'opened') or '0')
local probe = redis.call('HGET',KEYS[2],'probe') == ARGV[1]
local pause = tonumber(redis.call('HGET',KEYS[2],'pause') or '0')
local hint = tonumber(ARGV[3])
if hint > 0 and now+hint > pause then
  pause = now+hint
  redis.call('HSET',KEYS[2],'pause',pause,'pauseKind',ARGV[2] == 'rate' and 'cooldown' or 'circuit')
end
if probe then redis.call('HDEL',KEYS[2],'probe','probeUntil') end
if opened == 0 or probe then
  if ARGV[2] == 'reachable' then
    redis.call('HDEL',KEYS[2],'opened','failures','first')
  elseif ARGV[2] == 'transient' then
    local first = tonumber(redis.call('HGET',KEYS[2],'first') or '0')
    if first == 0 or now-first > 60000 then
      redis.call('HSET',KEYS[2],'first',now,'failures',0)
    end
    local failures = redis.call('HINCRBY',KEYS[2],'failures',1)
    if probe or failures >= 3 then redis.call('HSET',KEYS[2],'opened',now+30000) end
  end
end
redis.call('PEXPIRE',KEYS[2],math.max(150000,pause-now+60000))
`;

let connection:Redis|undefined;
function redis() {
  if(!connection||connection.status==='end') {
    connection=new Redis(process.env.REDIS_URL||'redis://127.0.0.1:56379',{
      connectTimeout:1000,commandTimeout:1200,maxRetriesPerRequest:0,retryStrategy:()=>null
    });
    connection.on('error',()=>undefined);
  }
  return connection;
}

export function closeProviderCoordination() {
  connection?.disconnect();
  connection=undefined;
}

function digest(value:string) {
  return createHash('sha256').update(value).digest('hex');
}

type Permit={slots:string;circuit:string;token:string};
export type ProviderOutcome='reachable'|'transient'|'rate'|'aborted';

export async function acquireGeminiPermit(url:string,key:string,model:string):
Promise<{kind:'allowed';permit:Permit}|{kind:'busy'|'cooldown'|'circuit';waitMs:number}> {
  const endpoint=new URL(url);
  const prefix='leadforge:gemini:{'+digest(endpoint.origin+'\0'+key)+'}';
  const slots=prefix+':slots';
  const circuit=prefix+':circuit:'+digest(endpoint.pathname+'\0'+model);
  const limit=Number(process.env.GEMINI_MAX_CONCURRENT??2);
  const concurrency=Number.isInteger(limit)&&limit>=1&&limit<=4?limit:2;
  const token=randomUUID();
  const [kind,waitMs]=await redis().eval(acquireScript,2,slots,circuit,concurrency,token) as
    ['allowed'|'busy'|'cooldown'|'circuit',number];
  return kind==='allowed'?{kind,permit:{slots,circuit,token}}:{kind,waitMs};
}

export async function releaseGeminiPermit(permit:Permit,outcome:ProviderOutcome,retryAfterMs:number) {
  await redis().eval(releaseScript,2,permit.slots,permit.circuit,permit.token,outcome,retryAfterMs);
}
