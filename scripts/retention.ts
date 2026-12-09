import { pool,transaction } from '../apps/api/src/db';
import { localDemo } from '../apps/api/src/auth';

const apply=process.argv.includes('--apply');
if(!localDemo) throw new Error('This retention command targets the local application only.');
const rules=[
  ['invitations',"expires_at<now()-interval '30 days'"],
  ['google_oauth_states',"expires_at<now()-interval '1 day'"],
  ['ai_requests',"(status<>'started' and created_at<now()-interval '90 days') or (status='started' and created_at<now()-interval '7 days')"],
  ['workspace_erasure',"state='Complete' and completed_at<now()-interval '90 days'"],
] as const;
try {
  const summary=await transaction(async db=>{
    const result:Record<string,number>={};
    for(const [table,expired] of rules) {
      const found=apply?
        await db.query(`with expired as (select ctid from ${table} where ${expired} limit 5000 for update skip locked)
          delete from ${table} t using expired e where t.ctid=e.ctid`):
        await db.query<{count:number}>(`select count(*)::int count from ${table} where ${expired}`);
      result[table]=apply?found.rowCount??0:found.rows[0].count;
    }
    return result;
  });
  console.log(JSON.stringify({mode:apply?'applied':'dry-run',...summary}));
} finally {await pool.end();}
