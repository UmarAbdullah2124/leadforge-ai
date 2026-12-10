import 'dotenv/config';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { portfolioGemini } from './demo';
import { errorCode,logEvent } from './telemetry';
export function connectDatabase(connectionString: string | undefined, caBase64?: string, max = 12) {
  if (caBase64 && connectionString && /[?&]ssl(mode|cert|key|rootcert)?=/i.test(connectionString)) {
    throw new Error('Remove SSL query parameters from the database URL when providing the Supabase CA.');
  }
  return new Pool({
    connectionString,max,connectionTimeoutMillis:5000,allowExitOnIdle:true,
    ssl: caBase64 ? { ca: Buffer.from(caBase64,'base64').toString('utf8'), rejectUnauthorized:true } : undefined,
  });
}
export const pool = connectDatabase(process.env.DATABASE_URL,process.env.DATABASE_CA_BASE64,process.env.HOSTED_DEMO==='true'?4:12);
export const meterPool=connectDatabase(process.env.DATABASE_URL,process.env.DATABASE_CA_BASE64,3);
for(const database of [pool,meterPool]) database.on('error',error=>logEvent('db_idle_error',{code:errorCode(error)}));

export async function transaction<T>(run: (db: PoolClient) => Promise<T>, actor?: string,database=pool): Promise<T> {
  const start=performance.now();
  const db = await database.connect();
  const wait=Math.round(performance.now()-start);
  if(wait>=100) logEvent('database_connection_wait',{latency_ms:wait});
  try {
    await db.query('begin');
    await db.query('set local search_path = leadforge, public, extensions');
    await db.query("set local statement_timeout='15s'; set local lock_timeout='12s'");
    if (actor) {
      await db.query('set local role authenticated');
      await db.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claims',$2,true)", [actor, JSON.stringify({ sub: actor, role: 'authenticated' })]);
    } else if(portfolioGemini) await db.query("select set_config('leadforge.portfolio_gemini','on',true)");
    const result = await run(db);
    await db.query('commit');
    return result;
  } catch (error) {
    await db.query('rollback');
    throw error;
  } finally {
    db.release();
  }
}
export async function rows<T extends QueryResultRow>(db: PoolClient, sql: string, values: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, values)).rows;
}
export async function first<T extends QueryResultRow>(db: PoolClient, sql: string, values: unknown[] = []): Promise<T | undefined> {
  return (await rows<T>(db, sql, values))[0];
}
export function localDate(timeZone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)?.value).join('-');
}
