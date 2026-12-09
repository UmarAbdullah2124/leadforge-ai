import { config } from 'dotenv';
import { connectDatabase } from '../apps/api/src/db';
import { provisionReviewer,setupDemoDatabase } from './hosted-demo';

config({path:'.env.hosted-demo',quiet:true});

function operatorDatabase() {
  const project=process.env.DEMO_PROJECT_REF || '';
  const connection=process.env.DEMO_ADMIN_DATABASE_URL || '';
  const ca=process.env.DEMO_DB_CA_BASE64 || '';
  let target:URL;
  try { target=new URL(connection); }
  catch { throw new Error('Set DEMO_ADMIN_DATABASE_URL to the demo project Session pooler URL.'); }
  if (!/^[a-z0-9]{20}$/.test(project) || target.protocol!=='postgresql:' || !target.hostname.endsWith('.pooler.supabase.com')
    || target.port!=='5432' || target.username!=='postgres.'+project || target.pathname!=='/postgres' || !target.password || !ca) {
    throw new Error('Check the demo project reference, Session pooler URL and Supabase CA in .env.hosted-demo.');
  }
  return connectDatabase(connection,ca,2);
}

const action=process.argv[2];
try {
  const db=operatorDatabase();
  try {
    if (action==='setup') {
      await setupDemoDatabase(db,process.env.DEMO_API_DB_PASSWORD||'',process.env.DEMO_WORKER_DB_PASSWORD||'',process.env.DEMO_PROVISIONER_DB_PASSWORD);
      console.log('Demo migrations and database roles are ready.');
    } else if (action==='reviewer') {
      const result=await provisionReviewer(db,process.env.DEMO_REVIEWER_EMAIL||'',process.env.DEMO_REVIEWER_NAME||'');
      console.log(result.created?'Created and seeded reviewer workspace.':'Reviewer workspace already exists and was preserved.',result.workspace);
    } else {
      throw new Error('Use npm run demo:setup or npm run demo:reviewer.');
    }
  } finally { await db.end(); }
} catch(error) {
  const detail=error instanceof Error?error.message:'Unknown error';
  const code=(error as {code?:string})?.code;
  // Avoid echoing connection strings or database password statements from provider errors.
  console.error(code?'Demo database command failed ('+code+').':detail.replace(/postgres(?:ql)?:\/\/[^\s]+/gi,'[database URL]'));
  process.exitCode=1;
}
