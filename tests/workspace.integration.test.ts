import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { afterAll,beforeAll,expect,it } from 'vitest';
import supertest from 'supertest';
import { createApp } from '../apps/api/src/http';
import { pool,rows,transaction } from '../apps/api/src/db';
import { removeFixturePair,removeFixtureWorkspace,seedFixturePair } from './fixtures';

const api=supertest(createApp());
const root='/api/v1';
const password=process.env.DEMO_PASSWORD||'LeadForge-demo-2026!';
const reviewerEmail='owner.second@example.test';
let owner='',reviewer='',reviewerId='',rep='',repId='';

async function signIn(email:string) {
  const response=await fetch((process.env.LOCAL_AUTH_URL||'http://127.0.0.1:55431')+'/token?grant_type=password',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password}),
  });
  if(!response.ok)throw new Error('Start and seed the local demo before checking memberships.');
  const session=await response.json() as {access_token:string;user:{id:string}};
  return { token:'Bearer '+session.access_token,id:session.user.id };
}
beforeAll(async()=>{
  owner=(await signIn('umar.demo@example.test')).token;
  ({token:reviewer,id:reviewerId}=await signIn(reviewerEmail));
  ({token:rep,id:repId}=await signIn('noah.demo@example.test'));
});
afterAll(async()=>{await pool.end();});

async function withWorkspace(run:(workspace:string,path:(suffix:string)=>string)=>Promise<void>) {
  const workspace=(await api.post(root+'/workspaces').set('Authorization',owner)
    .send({name:'QA API '+randomUUID().slice(0,8)}).expect(201)).body.id as string;
  try {await run(workspace,suffix=>root+'/workspaces/'+workspace+suffix);}
  finally {await removeFixtureWorkspace(workspace);}
}
async function invite(path:(suffix:string)=>string) {
  const result=await api.post(path('/invitations')).set('Authorization',owner)
    .send({email:reviewerEmail,role:'manager'}).expect(201);
  return result.body.token as string;
}
const accept=(token:string,auth=reviewer)=>api.post(root+'/invitations/accept').set('Authorization',auth).send({token});

it('expires outstanding invitations when removing a workspace member',async()=>{
  await withWorkspace(async(workspace,path)=>{
    const first=await invite(path);
    await accept(first,rep).expect(422);
    await accept(first).expect(200);
    await accept(first).expect(404);
    const memberships=await api.get(root+'/workspaces').set('Authorization',reviewer).expect(200);
    expect(memberships.body).toEqual(expect.arrayContaining([expect.objectContaining({id:workspace,role:'manager'})]));
    const outstanding=await invite(path);
    await api.delete(path('/members/'+reviewerId)).set('Authorization',owner).expect(200);
    await api.get(path('/leads')).set('Authorization',reviewer).expect(404);
    expect(await transaction(db=>rows(db,'select id from workspaces where id=$1',[workspace]),reviewerId)).toEqual([]);
    await accept(outstanding).expect(404);
    await accept(await invite(path)).expect(200);
  });
});

it('preserves owned CRM records and history for remaining members after removal',async()=>{
  await withWorkspace(async(workspace,path)=>{
    await accept(await invite(path)).expect(200);
    const lead=(await api.post(path('/leads')).set('Authorization',reviewer)
      .send({name:'QA Member',company:'QA Sales',email:'member-sales@example.test'}).expect(201)).body.id;
    await api.patch(path('/leads/'+lead)).set('Authorization',reviewer).send({status:'Qualified'}).expect(200);
    const deal=(await api.post(path('/leads/'+lead+'/convert')).set('Authorization',reviewer).set('Idempotency-Key',randomUUID())
      .send({title:'QA sales deal',amount:4500,currency:'USD'}).expect(201)).body.id;
    await api.patch(path('/deals/'+deal+'/stage')).set('Authorization',reviewer)
      .send({stage:'Proposal',version:1}).expect(200);
    const {body:memberships}=await api.get(root+'/workspaces').set('Authorization',reviewer).expect(200);
    const date=memberships.find((item:{id:string})=>item.id===workspace).date;
    const task=(await api.post(path('/tasks')).set('Authorization',reviewer).send({
      title:'QA follow-up',due:date,priority:'Medium',dealId:deal,
    }).expect(201)).body.id;
    await api.delete(path('/members/'+reviewerId)).set('Authorization',owner).expect(200);
    await api.get(path('/deals/'+deal)).set('Authorization',reviewer).expect(404);
    const remainingLead=await api.get(path('/leads/'+lead)).set('Authorization',owner).expect(200);
    expect(remainingLead.body).toMatchObject({id:lead,owner_id:reviewerId,owner:'Former member'});
    const remainingDeal=await api.get(path('/deals/'+deal)).set('Authorization',owner).expect(200);
    expect(remainingDeal.body.history).toEqual(expect.arrayContaining([
      expect.objectContaining({stage:'Proposal',actor:'Former member'}),
    ]));
    const remainingTasks=await api.get(path('/tasks')).set('Authorization',owner).expect(200);
    expect(remainingTasks.body).toEqual(expect.arrayContaining([expect.objectContaining({id:task,owner:'Former member'})]));
    await api.patch(path('/tasks/'+task)).set('Authorization',owner).send({completed:true}).expect(200);
    const report=await api.get(path('/reports/summary')).set('Authorization',owner).expect(200);
    expect(report.body).toMatchObject({openCount:1,openValue:4500,today:0});
    const settings=await api.get(path('/settings')).set('Authorization',owner).expect(200);
    expect(settings.body.audit).toEqual(expect.arrayContaining([expect.objectContaining({action:'Lead created',actor:'Former member'})]));
  });
});

it('does not restore a removed demo membership when seeding again',async()=>{
  const suffix=' QA-reseed-'+randomUUID().slice(0,8);
  try{
    seedFixturePair(suffix);
    const {body:workspaces}=await api.get(root+'/workspaces').set('Authorization',owner).expect(200);
    const fixture=workspaces.find((workspace:{name:string})=>workspace.name==='Demo Agency'+suffix);
    const path=root+'/workspaces/'+fixture.id;
    await api.get(path+'/leads').set('Authorization',rep).expect(200);
    await api.delete(path+'/members/'+repId).set('Authorization',owner).expect(200);
    seedFixturePair(suffix);
    await api.get(path+'/leads').set('Authorization',rep).expect(404);
    const report=await api.get(path+'/reports/summary').set('Authorization',owner).expect(200);
    expect(report.body).toMatchObject({openCount:7,openValue:114500,wonRevenue:36500});
  }finally{
    await removeFixturePair(suffix);
  }
});
