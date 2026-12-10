import { execFileSync } from 'node:child_process';
import { pool,transaction } from '../apps/api/src/db';
import { removeDocument } from '../apps/api/src/storage';

export async function removeFixtureWorkspace(id:string) {
  if(process.env.LOCAL_DEMO!=='true')throw new Error('Workspace test cleanup is local-only.');
  await transaction(async db=>{
    const target=await db.query("select 1 from workspaces where id=$1 and (name like 'QA API %' or name like 'Demo Agency QA%' or name like 'Second Studio QA%')",[id]);
    if(!target.rowCount)return;
    const documents=await db.query<{id:string}>('select id from documents where workspace_id=$1 and (stored or content_hash is not null) for update',[id]);
    for(const document of documents.rows) await removeDocument(id,document.id);
    for(const table of ['ai_requests','google_jobs','google_meetings','gmail_threads','google_oauth_states','google_connections',
      'assistant_turns','notifications','rule_runs','rule_events','rule_versions','rules','documents','ai_usage','outbox','reply_reviews','jobs','deliveries',
      'approvals','draft_versions','drafts','activities','deal_history','tasks','deals','qualifications','leads','contacts',
      'companies','idempotency','audit','invitations','memberships','workspace_erasure']) {
      await db.query('delete from '+table+' where workspace_id=$1',[id]);
    }
    await db.query('delete from workspaces where id=$1',[id]);
  });
}
export function seedFixturePair(suffix:string) {
  if(process.env.LOCAL_DEMO!=='true'||!suffix.startsWith(' QA')) throw new Error('Use a local QA workspace suffix.');
  execFileSync(process.execPath,['--import','tsx','scripts/seed.ts'],{
    env:{...process.env,DEMO_WORKSPACE_SUFFIX:suffix},stdio:'pipe',
  });
}

export async function removeFixturePair(suffix:string) {
  if(!suffix.startsWith(' QA')) throw new Error('Use a QA workspace suffix.');
  const {rows}=await pool.query<{id:string}>('select id from leadforge.workspaces where name=any($1::text[])',
    [['Demo Agency'+suffix,'Second Studio'+suffix]]);
  for(const item of rows)await removeFixtureWorkspace(item.id);
}

export async function finishFixtureSuffix(suffix:string) {
  try {
    for(const device of ['desktop','phone']) await removeFixturePair(suffix+' '+device);
  } finally {await pool.end();}
}
