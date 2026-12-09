import { readFile } from 'node:fs/promises';
import type { Pool, PoolClient } from 'pg';
import { email as emailSchema,line } from '@leadforge/shared';
import { demoFixtures,demoId,seedDemoAgency } from './demo-fixtures';
import { migrate } from './migrations';

async function inTransaction<T>(pool:Pool, run:(db:PoolClient)=>Promise<T>) {
  const db=await pool.connect();
  try {
    await db.query('begin');
    const result=await run(db);
    await db.query('commit');
    return result;
  } catch(error) {
    await db.query('rollback');
    throw error;
  } finally {db.release();}
}

export async function setupDemoDatabase(pool:Pool,apiPassword:string,workerPassword:string,provisionerPassword?:string) {
  const passwords=[apiPassword,workerPassword,...(provisionerPassword?[provisionerPassword]:[])];
  if (!passwords.every(password=>/^[0-9a-f]{64}$/i.test(password)) || new Set(passwords).size!==passwords.length) {
    throw new Error('Supply a different 64-character hexadecimal password for each database role.');
  }
  await migrate(pool);
  const sql=await readFile('deploy/render/database-roles.sql','utf8');
  await inTransaction(pool,async db=>{
    await db.query(sql);
    const roles=[['lf_demo_api',apiPassword],['lf_demo_worker',workerPassword]];
    if(provisionerPassword) {
      await db.query(await readFile('deploy/render/public-demo-role.sql','utf8'));
      roles.push(['lf_demo_provisioner',provisionerPassword]);
    }
    for(const [role,password] of roles) {
      const {rows}=await db.query<{statement:string}>("select format('alter role %I login password %L',$1::text,$2::text) statement",[role,password]);
      await db.query(rows[0].statement);
    }
  });
}

export async function provisionReviewer(pool:Pool,reviewerEmail:string,reviewerName:string) {
  const email=emailSchema.parse(reviewerEmail.trim());
  const name=line.parse(reviewerName);
  return inTransaction(pool,async db=>{
    const {rows:[user]}=await db.query<{id:string}>(
      'select id from auth.users where lower(email)=$1 and email_confirmed_at is not null limit 1',[email]);
    if (!user) throw new Error('Create and confirm the reviewer account in the demo Auth Dashboard first.');
    const workspace=demoId('hosted-reviewer:'+user.id);
    await db.query('set local search_path=leadforge,public');
    await db.query('insert into profiles(id,name,email) values($1,$2,$3) on conflict (id) do nothing',[user.id,name,email]);
    const created=await db.query(`insert into workspaces(id,name,timezone,demo_date,created_by)
      values($1,$2,$3,$4,$5) on conflict (id) do nothing returning id`,
      [workspace,demoFixtures.workspace.name,demoFixtures.timeZone,demoFixtures.asOf,user.id]);
    if(!created.rowCount) return { workspace,created:false };
    await db.query("insert into memberships(workspace_id,user_id,role) values($1,$2,'owner')",[workspace,user.id]);
    const owners=Object.fromEntries(demoFixtures.workspace.members.map(member=>[member.key,user.id]));
    await seedDemoAgency(db,workspace,owners,key=>demoId(workspace+':'+key));
    return { workspace,created:true };
  });
}
