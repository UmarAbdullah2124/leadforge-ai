import 'dotenv/config';
import { createHmac } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import type { Request, Response } from 'express';
import { demoAuthConfig,hostedDemo } from './demo';

export const localDemo = process.env.LOCAL_DEMO === 'true' && process.env.NODE_ENV !== 'production';
export const localAuthUrl = process.env.LOCAL_AUTH_URL || 'http://127.0.0.1:55431';
const localSigningSecret = process.env.LOCAL_AUTH_JWT_SECRET || 'leadforge-local-development-signing-secret-only';

export function localToken(role: 'anon' | 'service_role') {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const data = encode({ alg: 'HS256', typ: 'JWT' }) + '.' + encode({ role, iss: 'leadforge-local', exp: 2147483647 });
  return data + '.' + createHmac('sha256',localSigningSecret).update(data).digest('base64url');
}
export function authKey() {
  if(hostedDemo) return demoAuthConfig().key;
  return localDemo ? localToken('anon') : process.env.SUPABASE_ANON_KEY || '';
}

export async function verifiedUser(token: string) {
  if(localDemo&&!process.env.SUPABASE_URL) {
    const res=await fetch(localAuthUrl+'/user',{headers:{Authorization:'Bearer '+token},
      redirect:'error',signal:AbortSignal.timeout(5000)});
    if(res.status===401||res.status===403) return null;
    if(!res.ok) throw new Error('Supabase Auth is unavailable');
    return await res.json() as import('@supabase/supabase-js').User;
  }
  const host = process.env.SUPABASE_URL || 'http://127.0.0.1:' + (process.env.PORT || '4000');
  const client = createClient(host, authKey(), { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const { data, error } = await client.auth.getUser(token);
  if (error && (error.status === 0 || (error.status || 0) >= 500)) throw new Error('Supabase Auth is unavailable');
  return error ? null : data.user;
}

export async function proxyLocalAuth(req: Request, res: Response) {
  if (!localDemo) { res.sendStatus(404); return; }
  const suffix = req.originalUrl.slice('/auth/v1'.length);
  const authPath = suffix.split('?')[0];
  const allowedPaths = ['/token','/user','/signup','/verify','/recover','/logout','/resend','/settings','/health'];
  if (!allowedPaths.includes(authPath)) { res.sendStatus(404); return; }
  const headers = new Headers();
  for (const name of ['authorization', 'content-type', 'x-client-info', 'x-supabase-api-version']) {
    const value = req.get(name);
    if (value) headers.set(name,value);
  }
  const upstream = await fetch(localAuthUrl + suffix, {
    method: req.method, headers,
    body: req.method === 'GET' || req.method === 'HEAD' ? undefined : JSON.stringify(req.body ?? {}),
    redirect: 'manual', signal: AbortSignal.timeout(10000),
  });
  for (const name of ['content-type','location','retry-after']) {
    const value = upstream.headers.get(name);
    if (value) res.setHeader(name,value);
  }
  res.status(upstream.status).send(Buffer.from(await upstream.arrayBuffer()));
}
