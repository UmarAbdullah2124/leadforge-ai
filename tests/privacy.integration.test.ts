import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { afterAll,beforeAll,expect,it } from 'vitest';
import supertest from 'supertest';
import { localAuthUrl,localToken } from '../apps/api/src/auth';
import { createApp } from '../apps/api/src/http';
import { meterPool,pool } from '../apps/api/src/db';
import { loadDocument,storeDocument } from '../apps/api/src/storage';
import { removeFixtureWorkspace } from './fixtures';

const root='/api/v1',http=supertest(createApp()),workspaces:string[]=[];
type Actor={id:string;email:string;token:string};
let a:Actor,b:Actor,c:Actor;
const admin='Bearer '+localToken('service_role');
const accounts:Actor[]=[];
const send=(person:Actor,method:'get'|'post'|'patch'|'delete',path:string)=>
  http[method](root+path).set('Authorization',person.token);
const ws=(person:Actor,method:'get'|'post'|'patch'|'delete',w:string,path:string)=>send(person,method,'/workspaces/'+w+path);
const confirmation=(value:string)=>({confirmation:value,confirmed:true});

async function account() {
  const email='qa-privacy-'+randomUUID()+'@example.test',password='Test!'+randomUUID();
  const create=await fetch(localAuthUrl+'/admin/users',{method:'POST',headers:{Authorization:admin,'Content-Type':'application/json'},
    body:JSON.stringify({email,password,email_confirm:true})});
  expect(create.ok).toBe(true);
  const login=await fetch(localAuthUrl+'/token?grant_type=password',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({email,password})});
  expect(login.ok).toBe(true);
  const auth=await login.json();
  const item={id:auth.user.id,email,token:'Bearer '+auth.access_token};
  accounts.push(item);
  return item;
}
async function workspace(actor:Actor) {
  const name='QA API Privacy '+randomUUID();
  const {body}=await send(actor,'post','/workspaces').send({name}).expect(201);
  workspaces.push(body.id);
  return {id:body.id as string,name,privacy:'/privacy/workspaces/'+body.id};
}
async function invite(owner:Actor,other:Actor,w:string) {
  const {body}=await ws(owner,'post',w,'/invitations').send({email:other.email,role:'representative'}).expect(201);
  await send(other,'post','/invitations/accept').send({token:body.token}).expect(200);
}
async function document(actor:Actor,w:string,value:string) {
  const {body}=await ws(actor,'post',w,'/documents').send({name:'Price list.md',body:value,visibility:'staff'}).expect(202);
  await expect.poll(async()=>{
    const result=await ws(actor,'get',w,'/documents').expect(200);
    return result.body.find((item:{id:string})=>item.id===body.id)?.state;
  },{timeout:10000,interval:200}).toBe('Indexed');
  return body.id as string;
}
beforeAll(async()=>{[a,b,c]=await Promise.all([account(),account(),account()]);});
afterAll(async()=>{
  try {
    for(const w of workspaces) await removeFixtureWorkspace(w);
    for(const user of accounts) {
      // Only test accounts created by this suite are removed here.
      await pool.query('delete from leadforge.profiles where id=$1',[user.id]);
      await fetch(localAuthUrl+'/admin/users/'+user.id,{method:'DELETE',headers:{Authorization:admin}});
    }
  } finally {await Promise.all([pool.end(),meterPool.end()]);}
});

it('exports an owner workspace with private originals, then removes only that tenant and its pending work',async()=>{
  const w=await workspace(a),other=await workspace(b);
  await invite(a,c,w.id);
  const doc=await document(a,w.id,'Arden setup costs USD 2,200.');
  const orphan=randomUUID();
  await storeDocument(w.id,orphan,'text/plain',Buffer.from('Unreferenced synthetic original'));
  const otherDoc=await document(b,other.id,'Arden setup costs USD 7,100.');
  const {body:lead}=await ws(a,'post',w.id,'/leads').send({name:'Pending fixture',company:'Test',email:'pending.fixture@example.test'}).expect(201);
  const job=randomUUID();
  await pool.query("insert into leadforge.jobs(workspace_id,id,actor_id,lead_id,kind) values($1,$2,$3,$4,'qualify')",[w.id,job,a.id,lead.id]);
  await send(b,'get',w.privacy+'/export').expect(404);
  await send(c,'get',w.privacy+'/export').expect(403);
  const {body:exported}=await send(a,'get',w.privacy+'/export').expect(200);
  expect(exported.workspace.id).toBe(w.id);
  expect(exported.originals).toEqual([{id:doc,mediaType:'text/markdown',base64:Buffer.from('Arden setup costs USD 2,200.').toString('base64')}]);
  expect(exported.records.document_chunks[0]).not.toHaveProperty('embedding');
  expect(exported.records.invitations[0]).not.toHaveProperty('token_hash');
  expect(JSON.stringify(exported)).not.toContain(otherDoc);
  await send(a,'delete',w.privacy).send({confirmation:w.name}).expect(422);
  await send(a,'delete',w.privacy).send(confirmation('Incorrect')).expect(422);
  await send(b,'delete',w.privacy).send(confirmation(w.name)).expect(404);
  await send(c,'delete',w.privacy).send(confirmation(w.name)).expect(403);
  await send(a,'delete',w.privacy).send(confirmation(w.name)).expect(202);
  await ws(a,'get',w.id,'/documents').expect(404);
  await send(b,'get',w.privacy).expect(404);
  await expect.poll(async()=>(await send(a,'get',w.privacy).expect(200)).body.state,{timeout:10000,interval:250}).toBe('Complete');
  await send(a,'delete',w.privacy).send(confirmation(w.name)).expect(202,{state:'Complete'});
  expect((await pool.query('select id from leadforge.jobs where workspace_id=$1',[w.id])).rowCount).toBe(0);
  expect((await pool.query('select document_id from leadforge.document_chunks where workspace_id=$1',[w.id])).rowCount).toBe(0);
  await expect(loadDocument(w.id,doc)).rejects.toThrow();
  await expect(loadDocument(w.id,orphan)).rejects.toThrow();
  expect(Buffer.from(await loadDocument(other.id,otherDoc)).toString()).toBe('Arden setup costs USD 7,100.');
});

it('exports private account data, requires an owner handoff and erases the identity while preserving shared CRM',async()=>{
  const w=await workspace(c);
  await invite(c,b,w.id);
  const {body:lead}=await ws(c,'post',w.id,'/leads').send({name:'Shared opportunity',company:'Team',email:'shared.fixture@example.test'}).expect(201);
  await ws(c,'post',w.id,'/ai/chat').send({question:'Show pipeline by stage'}).expect(200);
  await ws(b,'post',w.id,'/ai/chat').send({question:'Show overdue tasks'}).expect(200);
  const {body:exported}=await send(c,'get','/privacy/account/export').expect(200);
  expect(exported.account.email).toBe(c.email);
  expect(JSON.stringify(exported)).toContain('Show pipeline by stage');
  expect(JSON.stringify(exported)).not.toContain('Show overdue tasks');
  await send(c,'delete','/privacy/account').send(confirmation(b.email)).expect(422);
  await send(c,'delete','/privacy/account').send(confirmation(c.email)).expect(409);
  await ws(c,'patch',w.id,'/members/'+b.id).send({role:'owner'}).expect(200);
  await send(c,'delete','/privacy/account').send(confirmation(c.email)).expect(200,{state:'Complete'});
  await send(c,'get','/workspaces').expect(401);
  await send(c,'get','/privacy/account/export').expect(401);
  expect((await ws(b,'get',w.id,'/leads/'+lead.id).expect(200)).body.owner_id).toBe(b.id);
  expect((await pool.query('select id from auth.users where id=$1',[c.id])).rowCount).toBe(0);
  expect((await pool.query('select name,email from leadforge.profiles where id=$1',[c.id])).rows[0])
    .toEqual({name:'Former member',email:'erased-'+c.id+'@invalid.example'});
  expect((await pool.query('select id from leadforge.assistant_turns where actor_id=$1',[c.id])).rowCount).toBe(0);
});
