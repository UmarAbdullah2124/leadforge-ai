import type { Router } from 'express';
import type { User } from '@supabase/supabase-js';
import { z } from 'zod';
import { localDemo } from '../auth';
import { first,rows,transaction } from '../db';
import { ApiError,required } from '../domain';
import { param } from '../http';
import { eraseAccount,exportAccount,requestWorkspaceErasure,workspaceExport } from '../services/lifecycle';

const confirmation=z.strictObject({confirmation:z.string().min(1).max(254),confirmed:z.literal(true)});
export function privacyRoutes(router:Router) {
  const local=()=>{if(!localDemo) throw new ApiError(403,'LOCAL_PRIVACY','This operation is available on the local application. Contact the deployment operator.');};
  router.get('/privacy/account/export',async(_req,res)=>{
    local();
    res.attachment('leadforge-account.json').json(await transaction(db=>exportAccount(db,res.locals.user as User)));
  });
  router.delete('/privacy/account',async(req,res)=>{
    local();
    const {confirmation:typed}=confirmation.parse(req.body);
    res.json(await transaction(db=>eraseAccount(db,res.locals.user as User,typed)));
  });
  router.get('/privacy/workspaces',async(_req,res)=>{
    local();
    const actor=(res.locals.user as User).id;
    res.json(await transaction(db=>rows(db,`select workspace_id,state,attempts,error from workspace_erasure
      where requester=$1 order by requested_at desc limit 10`,[actor])));
  });
  router.get('/privacy/workspaces/:id/export',async(req,res)=>{
    local();
    const w=param(req),actor=(res.locals.user as User).id;
    res.locals.workspace=w;
    res.attachment('leadforge-workspace.json').json(await transaction(db=>workspaceExport(db,w,actor)));
  });
  router.delete('/privacy/workspaces/:id',async(req,res)=>{
    local();
    const w=param(req),actor=(res.locals.user as User).id;
    res.locals.workspace=w;
    const {confirmation:typed}=confirmation.parse(req.body);
    res.status(202).json(await transaction(db=>requestWorkspaceErasure(db,w,actor,typed)));
  });
  router.get('/privacy/workspaces/:id',async(req,res)=>{
    local();
    const w=param(req),actor=(res.locals.user as User).id;
    res.locals.workspace=w;
    res.json(await transaction(async db=>required(await first(db,`select workspace_id,state,attempts,error
      from workspace_erasure e where workspace_id=$1 and (requester=$2 or exists(select 1 from memberships
      where workspace_id=e.workspace_id and user_id=$2 and role='owner'))`,[w,actor]),'Deletion request is unavailable.')));
  });
}
