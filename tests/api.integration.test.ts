import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import supertest from 'supertest';
import { createApp } from '../apps/api/src/http';
import { removeFixturePair,removeFixtureWorkspace,seedFixturePair } from './fixtures';
import { pool,rows,transaction } from '../apps/api/src/db';

const api=supertest(createApp());
const root='/api/v1';
const csv=readFileSync('docs/leadforge/fixtures/lead-import.csv','utf8');
const password=process.env.DEMO_PASSWORD||'LeadForge-demo-2026!';
const tokens:Record<string,string>={};
let demoAgency='',second='',sandbox='',horizon='',viewer='';
const suffix=' QA-api-'+randomUUID().slice(0,8);
const authorization=(key='owner')=>'Bearer '+tokens[key];
const path=(workspace:string,suffix:string)=>root+'/workspaces/'+workspace+suffix;

beforeAll(async()=>{
  seedFixturePair(suffix);
  for(const [key,email] of Object.entries({owner:'umar.demo@example.test',second:'owner.second@example.test',rep:'noah.demo@example.test'})){
    const response=await fetch((process.env.LOCAL_AUTH_URL||'http://127.0.0.1:55431')+'/token?grant_type=password',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password}),
    });
    if(!response.ok)throw new Error('Seed the local Auth workspaces before running integration tests.');
    const data=await response.json() as {access_token:string;user:{id:string}};
    tokens[key]=data.access_token;if(key==='second')viewer=data.user.id;
  }
  const a=await api.get(root+'/workspaces').set('Authorization',authorization()).expect(200);
  demoAgency=a.body.find((item:{name:string})=>item.name==='Demo Agency'+suffix).id;
  const b=await api.get(root+'/workspaces').set('Authorization',authorization('second')).expect(200);
  second=b.body.find((item:{name:string})=>item.name==='Second Studio'+suffix).id;
  const lead=await api.get(path(demoAgency,'/leads?q=Horizon')).set('Authorization',authorization()).expect(200);
  horizon=lead.body.items[0].id;
  const w=await api.post(root+'/workspaces').set('Authorization',authorization()).send({name:'QA API '+randomUUID().slice(0,8)}).expect(201);
  sandbox=w.body.id;
  await api.post(path(sandbox,'/leads')).set('Authorization',authorization()).send({name:'Maya Chen',company:'Horizon Commerce',email:'maya.horizon@example.com'}).expect(201);
});
afterAll(async()=>{
  if(sandbox)await removeFixtureWorkspace(sandbox);
  await removeFixturePair(suffix);
  await pool.end();
});
describe('workspace sales records',()=>{
  it('derives the expected fixture totals and ranked scores',async()=>{
    const report=await api.get(path(demoAgency,'/reports/summary')).set('Authorization',authorization()).expect(200);
    expect(report.body).toMatchObject({openCount:7,openValue:114500,wonCount:2,wonRevenue:36500,winRate:67,cohort:12,converted:5,conversion:42,overdue:3,today:2});
    expect(report.body.priority.map((lead:{score:number})=>lead.score)).toEqual([84,79,78]);
    const result=await api.get(path(demoAgency,'/leads/'+horizon)).set('Authorization',authorization()).expect(200);
    expect(result.body.qualification).toMatchObject({total:83.5});
    expect(result.body.qualification.result.evidence[3]).toMatchObject({source:'log2'});
  });
  it('enforces authentication, membership, representative assignment and PostgreSQL RLS',async()=>{
    await api.get(path(demoAgency,'/leads')).expect(401);
    await api.get(path(demoAgency,'/leads/'+horizon)).set('Authorization',authorization('second')).expect(404);
    await api.get(path(demoAgency,'/leads/'+horizon)).set('Authorization',authorization('rep')).expect(404);
    const lead=await api.get(path(second,'/leads')).set('Authorization',authorization('second')).expect(200);
    expect(lead.body.items).toHaveLength(1);
    expect(lead.body.items[0]).toMatchObject({email:'maya.horizon@example.com'});
    const tenants=await transaction(db=>rows<{workspace_id:string}>(db,'select distinct workspace_id from leads where workspace_id=any($1::uuid[])',[[demoAgency,second]]),viewer);
    expect(tenants).toEqual([{workspace_id:second}]);
    await api.post(path(demoAgency,'/invitations')).set('Authorization',authorization('rep')).send({email:'test@example.com',role:'manager'}).expect(403);
  });
  it('previews the supplied CSV, commits once under concurrent retries, and rejects a stale move',async()=>{
    const route=path(sandbox,'/leads/import');
    const preview=await api.post(route).set('Authorization',authorization()).send({mode:'preview',csv}).expect(200);
    expect(preview.body).toMatchObject({ready:1,duplicate:1,invalid:1});
    const key=randomUUID();
    const commit=()=>api.post(route).set('Authorization',authorization()).set('Idempotency-Key',key).send({mode:'commit',csv}).expect(200);
    const [a,b]=await Promise.all([commit(),commit()]);
    expect(a.body.created).toEqual(b.body.created);
    expect(a.body.imported).toBe(1);
    const id=a.body.created[0];
    const query=await api.get(path(sandbox,'/leads?q=Meridian')).set('Authorization',authorization()).expect(200);
    expect(query.body.items).toHaveLength(1);
    const create=()=>api.post(path(sandbox,'/leads/'+id+'/convert')).set('Authorization',authorization()).set('Idempotency-Key',randomUUID())
      .send({title:'Meridian redesign',amount:6000});
    await create().expect(422);
    await api.patch(path(sandbox,'/leads/'+id)).set('Authorization',authorization()).send({status:'Qualified'}).expect(200);
    const deals=await Promise.all([create().expect(201),create().expect(201)]);
    expect(deals[0].body.id).toBe(deals[1].body.id);
    const move=(stage:string,version:number,reason?:string)=>api.patch(path(sandbox,'/deals/'+deals[0].body.id+'/stage')).set('Authorization',authorization()).send({stage,version,reason});
    await move('Proposal',1).expect(200);
    await move('Negotiation',1).expect(409);
    await move('Won',2).expect(422);
    await move('Won',2,'Signed').expect(200);
    const summary=await api.get(path(sandbox,'/reports/summary')).set('Authorization',authorization()).expect(200);
    expect(summary.body).toMatchObject({openValue:0,wonRevenue:6000,wonCount:1});
  });
  it('paginates all seeded leads without repeating records in each sort order',async()=>{
    for (const sort of ['newest','score','name']) {
      let cursor:string|null=null;
      const ids=new Set<string>();
      do {
        const url=path(demoAgency,'/leads?'+new URLSearchParams({sort,limit:'5',...(cursor?{cursor}:{})}));
        const page=await api.get(url).set('Authorization',authorization()).expect(200);
        for(const item of page.body.items as {id:string}[]) {
          expect(ids.has(item.id)).toBe(false);
          ids.add(item.id);
        }
        cursor=page.body.nextCursor;
      }while(cursor);
      expect(ids.size).toBe(18);
    }
  });
  it('parses quoted commas, multiline fields and case-insensitive duplicates',async()=>{
    const input='name,company,email,brief\n"Test, Person", Example , demo@example.net ,"First line\nSecond line"\nAnother,Example,DEMO@example.net,More';
    const response=await api.post(path(sandbox,'/leads/import')).set('Authorization',authorization()).send({mode:'preview',csv:input}).expect(200);
    expect(response.body.rows[0]).toMatchObject({name:'Test, Person',company:'Example',email:'demo@example.net',brief:'First line\nSecond line',status:'Ready'});
    expect(response.body.rows[1].status).toBe('Duplicate');
  });
});
