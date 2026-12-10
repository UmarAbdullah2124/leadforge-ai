import { randomUUID } from 'node:crypto';
import { afterAll,afterEach,beforeAll,expect,test,vi } from 'vitest';
import { first,meterPool,pool,transaction } from '../apps/api/src/db';
import { acquirePortfolioGemini,releasePortfolioGemini } from '../apps/api/src/services/portfolio-gemini-quota';

const a=randomUUID(),b=randomUUID();
const model='gemini-3.5-flash-lite';
const embedding='gemini-embedding-001';
const body=JSON.stringify({text:'Fictional QA fixture'});

beforeAll(async()=>{
  if(process.env.LOCAL_DEMO!=='true'||!['127.0.0.1','localhost','[::1]'].includes(new URL(process.env.DATABASE_URL??'').hostname))
    throw new Error('Portfolio quota fixtures require the disposable local test database.');
  await transaction(async db=>{
    const owner=(await first<{id:string}>(db,"select created_by id from workspaces where name='Demo Agency' limit 1"))!.id;
    for(const id of [a,b]) {
      await db.query(`insert into workspaces(id,name,created_by,public_demo_expires_at,ai_hourly_limit)
        values($1,'QA API Gemini quota',$2,now()+interval '1 hour',40)`,[id,owner]);
      await db.query(`insert into demo_visitors(id,client_key,expires_at,cleanup_at,gemini_admitted_at)
        values($1,repeat('a',64),now()+interval '1 hour',now()+interval '1 hour',now())`,[id]);
    }
  });
});

afterEach(()=>vi.unstubAllEnvs());
afterAll(async()=>{
  if(process.env.LOCAL_DEMO==='true'&&['127.0.0.1','localhost','[::1]'].includes(new URL(process.env.DATABASE_URL??'').hostname)) {
    await transaction(async db=>{
      await db.query('delete from gemini_attempts where workspace_id=any($1::uuid[])',[[a,b]]);
      await db.query('delete from gemini_circuits where model=any($1::text[])',[[model,embedding]]);
      await db.query('delete from demo_visitors where id=any($1::uuid[])',[[a,b]]);
      await db.query('delete from workspaces where id=any($1::uuid[])',[[a,b]]);
    });
  }
  await Promise.all([pool.end(),meterPool.end()]);
});

test('serializes provider concurrency and enforces durable workspace and global quotas',async()=>{
  await expect(acquirePortfolioGemini(randomUUID(),model,body)).rejects.toMatchObject({code:'PROVIDER_RESPONSE'});
  vi.stubEnv('PORTFOLIO_GEMINI_GENERATION_WORKSPACE_RPD','1');
  vi.stubEnv('PORTFOLIO_GEMINI_GENERATION_RPD','2');
  const results=await Promise.all([acquirePortfolioGemini(a,model,body),acquirePortfolioGemini(b,model,body)]);
  expect(results.filter(Boolean)).toHaveLength(1);
  const winner=results[0]?a:b,other=results[0]?b:a;
  await releasePortfolioGemini((results[0]??results[1])!,'reachable',0);
  await expect(acquirePortfolioGemini(winner,model,body)).rejects.toMatchObject({code:'PROVIDER_RATE_LIMIT',retryable:false});
  const second=(await acquirePortfolioGemini(other,model,body))!;
  await releasePortfolioGemini(second,'rate',10000);
  await expect(acquirePortfolioGemini(winner,model,body)).rejects.toMatchObject({code:'PROVIDER_RATE_LIMIT',retryable:true});
  await transaction(db=>db.query('update gemini_circuits set pause_until=null where model=$1',[model]));
  vi.stubEnv('PORTFOLIO_GEMINI_GENERATION_WORKSPACE_RPD','2');
  await expect(acquirePortfolioGemini(winner,model,body)).rejects.toThrow('shared daily Gemini allowance');
});

test('opens the durable circuit, admits one probe and recovers after a successful attempt',async()=>{
  for(let attempt=0;attempt<3;attempt++) {
    await releasePortfolioGemini((await acquirePortfolioGemini(a,embedding,body))!,'transient',0);
  }
  await expect(acquirePortfolioGemini(b,embedding,body)).rejects.toMatchObject({code:'PROVIDER_UNAVAILABLE',retryable:true});
  await transaction(db=>db.query("update gemini_circuits set open_until=now()-interval '1 second' where model=$1",[embedding]));
  const probe=(await acquirePortfolioGemini(b,embedding,body))!;
  expect(probe.probe).toBe(true);
  expect(await acquirePortfolioGemini(a,embedding,body)).toBeNull();
  await releasePortfolioGemini(probe,'reachable',0);
  const recovered=(await acquirePortfolioGemini(a,embedding,body))!;
  expect(recovered.probe).toBe(false);
  await releasePortfolioGemini(recovered,'reachable',0);
});
