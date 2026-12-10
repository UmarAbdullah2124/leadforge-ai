import { randomBytes,createHash } from 'node:crypto';
import type { Router } from 'express';
import type { User } from '@supabase/supabase-js';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { email,id,line,roles,type Role } from '@leadforge/shared';
import { first,localDate,rows,transaction } from '../db';
import { audit,conflict,invalid,required } from '../domain';
import { managedDemoAccess,owner,param,type Scoped } from '../http';
import { lockIdentity,workingWorkspace } from '../services/lifecycle';

const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const expiredInvitation='This invitation has expired or was already used.';
function lockMembershipChanges(db:PoolClient,workspace:string) {
  return db.query('select pg_advisory_xact_lock(hashtextextended($1,2))',[workspace]);
}
export function workspaceRoutes(api:Router) {
  api.post('/invitations/accept',async(req,res)=>{
    managedDemoAccess();
    const user=res.locals.user as User;
    const token=z.string().min(32).max(120).parse(req.body.token);
    if(!user.email_confirmed_at) invalid('Verify your email before accepting the invitation.');
    const result=await transaction(async db=>{
      await lockIdentity(db,user.id);
      required(await first(db,'select 1 from auth.users where id=$1',[user.id]));
      const tokenHash=hash(token);
      const target=required(await first<{workspace_id:string}>(db,
        'select workspace_id from invitations where token_hash=$1',[tokenHash]),expiredInvitation);
      if(!await workingWorkspace(db,target.workspace_id)) conflict(expiredInvitation);
      await lockMembershipChanges(db,target.workspace_id);
      const invite=required(await first<{id:string;workspace_id:string;role:Role;email:string}>(db,`
        select id,workspace_id,role,email from invitations
        where workspace_id=$1 and token_hash=$2 and used_at is null and expires_at>clock_timestamp() for update`,
        [target.workspace_id,tokenHash]),expiredInvitation);
      if(invite.email!==user.email?.toLowerCase()) invalid('Sign in with the invited email address.');
      await db.query('insert into profiles(id,name,email) values($1,$2,$3) on conflict (id) do update set email=excluded.email',
        [user.id,user.user_metadata.name||user.email,user.email]);
      await db.query('insert into memberships values($1,$2,$3) on conflict do nothing',[invite.workspace_id,user.id,invite.role]);
      await db.query('update invitations set used_at=now() where id=$1',[invite.id]);
      await audit(db,invite.workspace_id,user.id,'Invitation accepted',invite.id);
      return {id:invite.workspace_id};
    });
    res.json(result);
  });
}
export function settingsRoutes(router:Router,scope:Scoped) {
  router.get('/settings',scope(async({db,w,role})=>({
    members:await rows(db,'select p.id,p.name,p.email,m.role from memberships m join profiles p on p.id=m.user_id where m.workspace_id=$1 order by p.name',[w]),
    audit:role==='representative'?[]:await rows(db,`select a.id,a.action,a.created_at,coalesce(p.name,'Former member') actor
      from audit a left join memberships m on (m.workspace_id,m.user_id)=(a.workspace_id,a.actor_id)
      left join profiles p on p.id=m.user_id where a.workspace_id=$1 order by a.created_at desc limit 50`,[w]),
    invitations:role!=='owner'?[]:await rows(db,'select id,email,role,expires_at,used_at from invitations where workspace_id=$1 order by expires_at desc limit 30',[w]),
    ai:process.env.AI_PROVIDER==='live'?(process.env.AI_API_KEY?'Live · '+(process.env.AI_MODEL??'model unavailable'):'Live provider disconnected'):'AI sample output',
  })));
  router.patch('/settings',scope(async({db,w,role,req,actor})=>{
    managedDemoAccess();
    owner(role);
    const input=z.object({name:line,timezone:line}).parse(req.body);
    try {localDate(input.timezone);} catch {invalid('Select a valid IANA timezone.');}
    await db.query('update workspaces set name=$2,timezone=$3 where id=$1',[w,input.name,input.timezone]);
    await audit(db,w,actor,'Workspace settings updated',w);
    return {id:w};
  }));
  router.post('/invitations',scope(async({db,w,actor,role,req})=>{
    managedDemoAccess();
    owner(role);
    const input=z.object({email,role:z.enum(['manager','representative'])}).parse(req.body);
    const token=randomBytes(32).toString('base64url');
    await lockMembershipChanges(db,w);
    const invite=required(await first(db,`insert into invitations(workspace_id,email,role,token_hash,expires_at)
      values($1,$2,$3,$4,clock_timestamp()+interval '7 days') returning id`,[w,input.email,input.role,hash(token)]));
    await audit(db,w,actor,'Invitation created',invite.id,{role:input.role,email:input.email});
    return {id:invite.id,token};
  },201));
  const changeMember=scope(async({db,w,actor,role,req})=>{
    managedDemoAccess();
    owner(role);
    const target=param(req);
    const input=req.method==='DELETE'?null:z.object({role:z.enum(roles)}).parse(req.body);
    await lockMembershipChanges(db,w);
    if(target===actor) return conflict('Another owner must change your own membership.');
    const current=required(await first<{role:Role;email:string}>(db,`select m.role,p.email from memberships m
      join profiles p on p.id=m.user_id where m.workspace_id=$1 and m.user_id=$2`,[w,target]));
    if(current.role==='owner'&&input?.role!=='owner') {
      const count=await first<{count:number}>(db,"select count(*)::int count from memberships where workspace_id=$1 and role='owner'",[w]);
      if((count?.count??0)<2) return conflict('A workspace needs an owner.');
    }
    if(input) {
      required(await first(db,'update memberships set role=$3 where workspace_id=$1 and user_id=$2 returning user_id',[w,target,input.role]));
    } else {
      required(await first(db,'delete from memberships where workspace_id=$1 and user_id=$2 returning user_id',[w,target]));
      await db.query(`update invitations set expires_at=clock_timestamp()
        where workspace_id=$1 and email=lower($2) and used_at is null and expires_at>clock_timestamp()`,[w,current.email]);
    }
    await audit(db,w,actor,input?'Member role changed':'Member removed',target,input||{});
    return {id:target};
  });
  router.patch('/members/:id',changeMember);
  router.delete('/members/:id',changeMember);
}
