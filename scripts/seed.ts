import { pool, transaction } from '../apps/api/src/db';
import { localAuthUrl, localDemo, localToken } from '../apps/api/src/auth';
import { demoFixtures as data, demoId as uid, seedDemoAgency } from './demo-fixtures';
import { rebrandLocalDemo } from './local-demo-upgrade';

const password = process.env.DEMO_PASSWORD || 'LeadForge-demo-2026!';
const ids: Record<string,string> = {};

async function seedUser(member: typeof data.workspace.members[number]) {
  const headers = { Authorization: 'Bearer '+localToken('service_role'), 'Content-Type': 'application/json' };
  const list = await fetch(localAuthUrl+'/admin/users?per_page=1000',{headers});
  if (!list.ok) throw new Error('Could not list local Auth users ('+list.status+')');
  const { users } = await list.json() as { users: { id: string; email: string }[] };
  let user = users.find(user => user.email === member.localTestEmail);
  if (!user) {
    const created = await fetch(localAuthUrl+'/admin/users', {
      method:'POST',headers,body:JSON.stringify({email:member.localTestEmail,password,email_confirm:true,user_metadata:{name:member.name}}),
    });
    if (!created.ok) throw new Error('Local Auth seed failed ('+created.status+'): '+await created.text());
    user = await created.json() as { id:string; email:string };
  }
  ids[member.key]=user.id;
}
try {
  if (!localDemo) throw new Error('The fixture seed requires LOCAL_DEMO=true.');
  const existingWorkspace=await rebrandLocalDemo();
  for (const member of [...data.workspace.members,...data.secondWorkspace.members]) await seedUser(member);
  const suffix = process.env.DEMO_WORKSPACE_SUFFIX || '';
  const workspace = (!suffix&&existingWorkspace)||uid(data.workspace.key+suffix);
  const second = uid(data.secondWorkspace.key+suffix);
  await transaction(async db => {
    for (const [w,id] of [[data.workspace,workspace],[data.secondWorkspace,second]] as const) {
      for (const member of w.members) {
        await db.query('insert into profiles values($1,$2,$3) on conflict do nothing',[ids[member.key],member.name,member.localTestEmail]);
      }
      const workspace=await db.query(`insert into workspaces(id,name,timezone,demo_date,created_by)
        values($1,$2,$3,$4,$5) on conflict do nothing returning id`,[id,w.name+suffix,data.timeZone,data.asOf,ids[w.members[0].key]]);
      if(workspace.rowCount) {
        for(const member of w.members) await db.query('insert into memberships values($1,$2,$3)',[id,ids[member.key],member.role]);
      }
    }
    await seedDemoAgency(db,workspace,ids);
    const other = data.secondWorkspace.sampleLead;
    await db.query('insert into companies(workspace_id,id,name) values($1,$2,$3) on conflict do nothing',[second,uid('beta-company'),other.company]);
    await db.query('insert into contacts(workspace_id,id,company_id,name,email) values($1,$2,$3,$4,$5) on conflict do nothing',[second,uid('beta-contact'),uid('beta-company'),other.contactName,other.email]);
    await db.query("insert into leads(workspace_id,id,contact_id,owner_id,source,created_on,brief) values($1,$2,$3,$4,'Website',$5,$6) on conflict do nothing",[second,uid(other.key),uid('beta-contact'),ids['beta-owner'],data.asOf,other.brief]);
  });
  console.log('Seeded Demo Agency and Second Studio.');
} finally { await pool.end(); }
