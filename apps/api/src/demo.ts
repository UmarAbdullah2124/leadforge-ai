import 'dotenv/config';
import { geminiChatEndpoint,geminiEmbeddingEndpoint } from './provider-json';

export const hostedDemo = process.env.HOSTED_DEMO === 'true';
export const publicDemo = process.env.PUBLIC_DEMO === 'true';
export const serverlessDemo = process.env.LEADFORGE_SERVERLESS === 'true';
export const portfolioGemini = hostedDemo && publicDemo && serverlessDemo && process.env.AI_PROVIDER === 'live';
export const portfolioCountries = new Set(['PK','IN','US','CA','AU','NZ','SG','JP']);
export const portfolioChatModel = 'gemini-3.5-flash-lite';
export const portfolioEmbeddingModel = 'gemini-embedding-001';

export function publicDemoConfig() {
  const auth=demoAuthConfig();
  const loopback=['127.0.0.1','localhost','[::1]'].includes(new URL(auth.url).hostname);
  const origin=new URL(process.env.APP_ORIGIN||'');
  const dbUrl=process.env.DEMO_PROVISIONER_DATABASE_URL||'';
  const database=new URL(dbUrl);
  const adminKey=process.env.SUPABASE_DEMO_AUTH_KEY||'';
  const storageKey=process.env.SUPABASE_STORAGE_SERVICE_KEY||'';
  const rateSecret=process.env.DEMO_RATE_SECRET||'';
  if(origin.origin!==process.env.APP_ORIGIN||(!loopback&&origin.protocol!=='https:')) throw new Error('Set APP_ORIGIN to the exact portfolio frontend origin.');
  if(!['postgres:','postgresql:'].includes(database.protocol)||!(
    loopback?database.username==='lf_demo_provisioner':database.username==='lf_demo_provisioner.'+new URL(auth.url).hostname.split('.')[0]&&
    database.hostname.endsWith('.pooler.supabase.com')&&!!process.env.DATABASE_CA_BASE64
  )) throw new Error('Set the dedicated public demo provisioning database connection.');
  if(!(adminKey&&storageKey&&(loopback||(/^sb_secret_/.test(adminKey)&&/^sb_secret_/.test(storageKey))))) {
    throw new Error('Configure the private Supabase Auth and Storage keys for the demo project.');
  }
  if(!/^[a-f0-9]{64}$/i.test(rateSecret)) throw new Error('Set a 64-character hexadecimal DEMO_RATE_SECRET.');
  const integer=(name:string,fallback:number,min:number,max:number)=>{
    const value=Number(process.env[name]||fallback);
    if(!Number.isInteger(value)||value<min||value>max) throw new Error('Invalid public demo setting '+name+'.');
    return value;
  };
  return {auth,origin:origin.origin,dbUrl,adminKey,rateSecret,
    ttlMinutes:integer('DEMO_TTL_MINUTES',120,15,1440),
    perHour:integer('DEMO_PER_IP_HOUR',5,1,50),
    maxWorkspaces:integer('DEMO_MAX_WORKSPACES',30,1,200),
    proxyHops:integer('DEMO_TRUST_PROXY_HOPS',0,0,2)};
}

export function assertHostedRuntime(service: 'web' | 'worker') {
  if(serverlessDemo&&(!hostedDemo||!publicDemo)) throw new Error('Vercel requires the public demo.');
  if(publicDemo&&!hostedDemo) throw new Error('PUBLIC_DEMO requires HOSTED_DEMO=true.');
  if (!hostedDemo) return;
  if (process.env.LOCAL_DEMO === 'true' || (!portfolioGemini&&process.env.AI_PROVIDER !== 'sample')) {
    throw new Error('Hosted demo requires LOCAL_DEMO=false and an approved AI configuration.');
  }
  if (!process.env.DATABASE_URL) throw new Error('Set the hosted DATABASE_URL.');
  const database = new URL(process.env.DATABASE_URL);
  const localDatabase=['127.0.0.1','localhost','[::1]'].includes(database.hostname);
  const expected = service === 'web' ? 'lf_demo_api' : 'lf_demo_worker';
  if (!localDatabase) {
    if (!database.username.startsWith(expected + '.') || !process.env.DATABASE_CA_BASE64) {
      throw new Error('Use the dedicated demo database role and Supabase CA for this service.');
    }
  }
  if (service === 'worker' && !serverlessDemo && !process.env.REDIS_URL) throw new Error('Set the private REDIS_URL for the hosted worker.');
  if(publicDemo) {
    if(process.env.GOOGLE_LIVE_OUTREACH==='true'||process.env.GOOGLE_LIVE_INVITES==='true' ||
        process.env.EMBEDDING_PROVIDER!==(portfolioGemini?'live':'sample')) {
      throw new Error('Public demo requires matching AI and embedding modes and disabled Google external operations.');
    }
    if(portfolioGemini && (process.env.VERCEL!=='1' || process.env.AI_API_URL!==geminiChatEndpoint ||
        process.env.EMBEDDING_API_URL!==geminiEmbeddingEndpoint || process.env.AI_MODEL!==portfolioChatModel ||
        process.env.EMBEDDING_MODEL!==portfolioEmbeddingModel || !process.env.AI_API_KEY || process.env.EMBEDDING_API_KEY)) {
      throw new Error('Configure the approved Gemini models with one dedicated server-side key on Vercel.');
    }
    const config=publicDemoConfig();
    if(!localDatabase) {
      const provisioner=new URL(config.dbUrl);
      const project=new URL(config.auth.url).hostname.split('.')[0];
      if(database.username!==expected+'.'+project||database.host!==provisioner.host||database.pathname!==provisioner.pathname) {
        throw new Error('Use the same Supabase project and pooler for all portfolio database roles.');
      }
    }
  }
}

export function demoAuthConfig() {
  const url = new URL(process.env.SUPABASE_URL || '');
  const loopback = ['127.0.0.1','localhost','[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' || (!loopback && url.protocol !== 'https:')) {
    throw new Error('Set SUPABASE_URL to the demo project origin.');
  }
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || '';
  let publicKey = /^sb_publishable_[A-Za-z0-9_-]+$/.test(key);
  if (loopback && key.split('.').length === 3) {
    try { publicKey = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8')).role === 'anon'; }
    catch { publicKey = false; }
  }
  if (!publicKey) throw new Error('Set SUPABASE_PUBLISHABLE_KEY to the public API key for the demo project.');
  return { url: url.origin, key };
}
