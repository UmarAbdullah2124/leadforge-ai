import { randomUUID } from 'node:crypto';
import express, { type Request, type Response } from 'express';
import helmet from 'helmet';
import Redis from 'ioredis';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { User } from '@supabase/supabase-js';
import { id, line, type Role } from '@leadforge/shared';
import { authKey,localAuthUrl,localDemo,proxyLocalAuth,verifiedUser } from './auth';
import { first, localDate, meterPool, rows, transaction } from './db';
import { demoAuthConfig,hostedDemo,portfolioCountries,portfolioGemini,publicDemo,publicDemoConfig,serverlessDemo } from './demo';
import { ApiError, audit, invalid, required } from './domain';
import { automationRoutes } from './routes/automation';
import { assistantRoutes } from './routes/assistant';
import { knowledgeRoutes } from './routes/knowledge';
import { crmRoutes } from './routes/crm';
import { reviewRoutes } from './routes/review';
import { googleCallback,googleRoutes } from './routes/google';
import { operationsRoutes } from './routes/operations';
import { privacyRoutes } from './routes/privacy';
import { lockIdentity,lockWorkspace } from './services/lifecycle';
import { demoDatabaseReady,startPublicDemo } from './services/public-demo';
import { errorCode,logEvent,requestLimits } from './telemetry';
import { ProviderRequestError } from './provider-json';
import { settingsRoutes, workspaceRoutes } from './routes/workspace';

export interface Context { db: PoolClient; w: string; actor: string; role: Role; date: string; req: Request }
export type WorkspaceActor = Omit<Context,'req'>;
export type Route = (context: Context) => Promise<unknown>;
export type Scoped = (callback: Route,status?: number,format?:'csv') => (req: Request,res: Response) => Promise<void>;
export function staff(role: Role) {
  if (role==='representative') throw new ApiError(403,'FORBIDDEN','An owner or manager must perform this action.');
}
export function owner(role: Role) {
  if (role!=='owner') throw new ApiError(403,'FORBIDDEN','Only workspace owners can perform this action.');
}
export function param(req: Request,key = 'id') { return id.parse(req.params[key]); }
export async function validOwner(c: WorkspaceActor,userId?: string) {
  if (!userId || userId===c.actor) return c.actor;
  staff(c.role);
  required(await first(c.db,'select 1 from memberships where workspace_id=$1 and user_id=$2',[c.w,userId]),'Select a current workspace member.');
  return userId;
}
export function requestKey(req: Request) { return z.string().trim().min(1).max(120).parse(req.get('Idempotency-Key')); }

export function managedDemoAccess() {
  if (hostedDemo) throw new ApiError(403,'DEMO_ACCESS_MANAGED','The demo operator manages reviewer access.');
}

function requirePortfolioRegion(req:Request) {
  if(portfolioGemini&&!portfolioCountries.has(req.get('x-vercel-ip-country')??''))
    throw new ApiError(403,'DEMO_REGION','Live Gemini access is unavailable in this region.');
}

export function createApp() {
  const publicAuth = hostedDemo ? demoAuthConfig() : undefined;
  const portfolio = publicDemo ? publicDemoConfig() : undefined;
  const app=express();
  const allowRequest=requestLimits(1800),allowAuth=requestLimits(180);
  app.disable('x-powered-by');
  if(portfolio) app.set('trust proxy',portfolio.proxyHops);
  app.use(helmet({contentSecurityPolicy:false}));
  if(portfolio) app.use('/api/v1',(req,res,next)=>{
    const origin=req.get('Origin');
    res.vary('Origin');
    if(origin&&origin!==portfolio.origin) {res.sendStatus(403);return;}
    if(origin) {
      res.set('Access-Control-Allow-Origin',portfolio.origin);
      res.set('Access-Control-Allow-Methods','GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
      res.set('Access-Control-Allow-Headers','Authorization, Content-Type, Idempotency-Key, X-Document-Name, X-Document-Visibility');
      res.set('Access-Control-Expose-Headers','Retry-After, X-Request-Id');
      res.set('Access-Control-Max-Age','600');
    }
    if(req.method==='OPTIONS') {res.sendStatus(204);return;}
    next();
  });
  app.use((req,res,next)=>{
    const started=performance.now();
    res.setHeader('X-Request-Id',randomUUID());
    if (hostedDemo) res.setHeader('X-Robots-Tag','noindex, nofollow');
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control','no-store');
    const auth=req.path.startsWith('/auth/v1');
    if(auth||req.path.startsWith('/api/')) {
      res.on('finish',()=>logEvent('request',{request_id:String(res.getHeader('X-Request-Id')),workspace_id:res.locals.workspace,
        operation:auth?'auth':typeof req.route?.path==='string'?req.route.path:'api',method:req.method,status:res.statusCode,
        latency_ms:Math.round(performance.now()-started),code:res.locals.code}));
      if(!(auth?allowAuth:allowRequest)(req.ip||'unknown')) {
        res.setHeader('Retry-After','60');
        return next(new ApiError(429,'RATE_LIMIT','Too many requests. Try again shortly.'));
      }
    }
    next();
  });
  app.use(express.json({limit:'1mb'}));
  app.use('/auth/v1',proxyLocalAuth);
  const api=express.Router();
  app.use('/api/v1',api);
  const live=(_req:Request,res:Response)=>{res.json({status:'ok'});};
  const ready=async(_req:Request,res:Response)=>{
    const redis=serverlessDemo?undefined:new Redis(process.env.REDIS_URL||'redis://127.0.0.1:56379',{lazyConnect:true,connectTimeout:1500,
      commandTimeout:1500,maxRetriesPerRequest:0,retryStrategy:()=>null});
    redis?.on('error',()=>{});
    try {
      const [database,queue,auth,provisioner]=await Promise.all([
        transaction(db=>first<{ready:boolean}>(db,`select to_regclass('leadforge.ai_requests') is not null
          and (not $1::boolean or session_user='lf_demo_api' and current_user='authenticated')
          and (not $2::boolean or to_regclass('leadforge.worker_leases') is not null)
          and (not $3::boolean or to_regclass('leadforge.gemini_attempts') is not null) as ready`,[hostedDemo,serverlessDemo,portfolioGemini]),
        '00000000-0000-0000-0000-000000000000'),
        redis?.ping()??Promise.resolve('PONG'),localDemo?fetch(localAuthUrl+'/health',{signal:AbortSignal.timeout(1500)}).then(response=>response.ok):true,
        demoDatabaseReady(),
      ]);
      if(!database?.ready||queue!=='PONG'||!auth||!provisioner) throw new Error('Dependency unavailable');
      res.json({status:'ok'});
    } catch {res.status(503).json({status:'unavailable'});}
    finally {redis?.disconnect();}
  };
  app.get('/health/live',live);
  app.get('/health/ready',ready);
  api.get('/health/live',live);
  api.get('/health/ready',ready);
  api.get('/health',hostedDemo?ready:live);
  api.get('/config',(_req,res)=>{
    res.json({ localDemo, hostedDemo, publicDemo, portfolioGemini, directUploads:serverlessDemo&&!portfolioGemini, authUrl:publicAuth?.url, authKey:publicAuth?.key || (localDemo?authKey():undefined) });
  });
  if(portfolio) api.post('/demo/sessions',async(req,res)=>{
    if(req.get('Origin')!==portfolio.origin||!req.is('application/json')) throw new ApiError(403,'DEMO_ORIGIN','Open the interactive demo from the portfolio page.');
    requirePortfolioRegion(req);
    if(portfolioGemini) z.strictObject({adult:z.literal(true)}).parse(req.body);
    else z.strictObject({}).parse(req.body);
    try {
      res.status(201).json(await startPublicDemo(req.ip||'unknown',portfolioGemini));
    } catch(error) {
      if(error instanceof ApiError&&error.status===429) res.set('Retry-After',error.code==='DEMO_RATE_LIMIT'?'3600':'300');
      throw error;
    }
  });
  api.get('/openapi.json',(_req,res)=>{res.sendFile('openapi.json',{root:import.meta.dirname});});
  googleCallback(api);
  api.use(async (req,res,next)=>{
    requirePortfolioRegion(req);
    const bearer=req.get('Authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    if (!bearer) throw new ApiError(401,'UNAUTHENTICATED','Sign in to continue.');
    const user=await verifiedUser(bearer);
    if (!user) throw new ApiError(401,'UNAUTHENTICATED','Sign in again to continue.');
    if(portfolioGemini&&!(await transaction(db=>first<{eligible:boolean}>(db,
      'select portfolio_ai_eligible($1) eligible',[user.id]),undefined,meterPool))?.eligible)
      throw new ApiError(401,'DEMO_SESSION','Start a new demo session and confirm the Gemini access requirements.');
    res.locals.user=user;
    next();
  });
  privacyRoutes(api);
  api.get('/workspaces',async (_req,res)=>{
    const user=res.locals.user as User;
    const list=await transaction(db=>rows<{id:string;name:string;timezone:string;role:Role;demo_date:string|null;expiresAt:Date|null}>(db,`
      select w.id,w.name,w.timezone,m.role,w.demo_date::text,w.public_demo_expires_at "expiresAt"
      from workspaces w join memberships m on m.workspace_id=w.id
      where m.user_id=$1 and (not $2::boolean or w.demo_date is not null)
        and (not $3::boolean or w.id=$1 and w.public_demo_expires_at>clock_timestamp())
      order by w.name`,[user.id,hostedDemo,publicDemo]),user.id);
    res.json(list.map(({demo_date,...w})=>({...w,date:demo_date||localDate(w.timezone)})));
  });
  api.post('/workspaces',async (req,res)=>{
    managedDemoAccess();
    const user=res.locals.user as User;
    const {name,timezone}=z.object({name:line,timezone:line.default('Asia/Karachi')}).parse(req.body);
    try { localDate(timezone); } catch { invalid('Select a valid IANA timezone.'); }
    const item=await transaction(async db=>{
      await lockIdentity(db,user.id);
      if(await first(db,'select 1 from profiles where id=$1 and erased_at is not null',[user.id])) invalid('This account is unavailable.');
      await db.query('insert into profiles(id,name,email) values($1,$2,$3) on conflict (id) do nothing',[user.id,user.user_metadata.name||user.email,user.email]);
      const w=required(await first<{id:string}>(db,'insert into workspaces(name,timezone,created_by) values($1,$2,$3) returning id',[name,timezone,user.id]));
      await db.query("insert into memberships values($1,$2,'owner')",[w.id,user.id]);
      await audit(db,w.id,user.id,'Workspace created',w.id);
      return w;
    });
    res.status(201).json(item);
  });
  workspaceRoutes(api);
  const group=express.Router({mergeParams:true});
  api.use('/workspaces/:workspaceId',group);
  const scoped:Scoped=(callback,status=200,format)=>async(req,res)=>{
    const actor=(res.locals.user as User).id;
    const w=param(req,'workspaceId');
    res.locals.workspace=w;
    const result=await transaction(async db=>{
      await lockWorkspace(db,w);
      const membership=required(await first<{role:Role;timezone:string;demo_date:string|null}>(db,`
        select m.role,w.timezone,w.demo_date::text from memberships m join workspaces w on w.id=m.workspace_id
        where m.workspace_id=$1 and m.user_id=$2 and (not $3::boolean or w.demo_date is not null)
          and (not $4::boolean or w.id=$2 and w.public_demo_expires_at>clock_timestamp())`,[w,actor,hostedDemo,publicDemo]),'Workspace is unavailable.');
      return callback({db,w,actor,role:membership.role,date:membership.demo_date||localDate(membership.timezone),req});
    },actor);
    if(format==='csv'&&typeof result==='string') res.status(status).attachment('leadforge-report.csv').type('text/csv').send(result);
    else res.status(status).json(result);
  };
  crmRoutes(group,scoped);
  reviewRoutes(group,scoped);
  settingsRoutes(group,scoped);
  automationRoutes(group,scoped);
  knowledgeRoutes(group,scoped);
  assistantRoutes(group,scoped);
  googleRoutes(group,scoped);
  operationsRoutes(group,scoped);
  api.use((_req,_res,next)=>next(new ApiError(404,'NOT_FOUND','This endpoint is unavailable.')));
  app.use((error: unknown,_req: Request,res: Response,_next: express.NextFunction)=>{
    const pgError=error as {code?:string;type?:string;constraint?:string};
    let status=500,code='INTERNAL',message='The request could not be completed. Please try again.';
    let retryAfterSeconds:number|undefined;
    if(error instanceof ProviderRequestError) {
      ({status,code,message}=error);
      if(error.retryAfterMs>0) {
        retryAfterSeconds=Math.ceil(error.retryAfterMs/1000);
        res.setHeader('Retry-After',retryAfterSeconds);
      }
    }
    else if (error instanceof ApiError) ({status,code,message}=error);
    else if(error instanceof z.ZodError) {status=422;code='INVALID_INPUT';message=error.issues.map(issue=>[issue.path.join('.'),issue.message].filter(Boolean).join(' — ')).join('. ');}
    else if(pgError.code==='23505') {status=409;code='CONFLICT';message='A matching record already exists.';}
    else if(pgError.code==='23514'&&pgError.constraint==='contact_opt_out_locked') {status=409;code='CONFLICT';message='This contact has opted out. Outreach permission cannot be restored through an edit.';}
    else if(pgError.code==='42501') {status=403;code='FORBIDDEN';message='Your role cannot perform this action.';}
    else if(pgError.type==='entity.too.large') {status=413;code='INVALID_INPUT';message='The upload is too large.';}
    else if(pgError.type==='entity.parse.failed') {status=422;code='INVALID_INPUT';message='The request body is invalid JSON.';}
    if(pgError.code==='57014'||pgError.code==='55P03') {status=503;code='DATABASE_BUSY';message='The request could not finish in time. Try again.';}
    res.locals.code=status===500?errorCode(error):code;
    res.status(status).json({error:{code,message,retryAfterSeconds,requestId:res.getHeader('X-Request-Id')}});
  });
  return app;
}
