import { first,rows,transaction } from '../apps/api/src/db';
import { localAuthUrl,localDemo,localToken } from '../apps/api/src/auth';
import { demoFixtures } from './demo-fixtures';

// The original seed used a name-derived ID. Keep that workspace and its foreign keys.
const originalWorkspaceId='072a8aac-0801-4256-aa11-9d0fb43e3f88';
const originalWorkspaceName='Codeve Studio';

export async function rebrandLocalDemo() {
  const loopback=(url:string)=>['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname);
  if(!localDemo||!loopback(localAuthUrl)||!process.env.DATABASE_URL||!loopback(process.env.DATABASE_URL)) {
    throw new Error('The demo seed requires local Auth and PostgreSQL.');
  }

  return transaction(async db=>{
    const workspace=await first(db,'select id from workspaces where id=$1 and demo_date=$2 for update',
      [originalWorkspaceId,demoFixtures.asOf]);
    if(!workspace) return undefined;

    const profiles=await rows<{id:string;email:string;auth_email:string|null}>(db,`select p.id,p.email,u.email auth_email
      from memberships m join profiles p on p.id=m.user_id left join auth.users u on u.id=p.id
      where m.workspace_id=$1 and p.erased_at is null`,[originalWorkspaceId]);
    for(const member of demoFixtures.workspace.members) {
      const email=member.localTestEmail;
      const previous=email.replace('.demo@example.test','.codeve@example.test');
      const profile=profiles.find(item=>item.email===previous);
      if(!profile||!profile.auth_email) continue;
      if(profile.auth_email===previous) {
        const response=await fetch(localAuthUrl+'/admin/users/'+profile.id,{
          method:'PUT',headers:{Authorization:'Bearer '+localToken('service_role'),'Content-Type':'application/json'},
          body:JSON.stringify({email,email_confirm:true}),redirect:'error',signal:AbortSignal.timeout(8000),
        });
        if(!response.ok) throw new Error('Could not rename the local demo Auth account ('+response.status+').');
        const updated=await response.json() as {id:string;email:string};
        if(updated.id!==profile.id||updated.email!==email) throw new Error('Local Auth returned an unexpected demo account.');
      } else if(profile.auth_email!==email) {
        continue;
      }
      await db.query('update profiles set email=$2 where id=$1 and email=$3',[profile.id,email,previous]);
    }

    await db.query('update workspaces set name=$2 where id=$1 and name=$3',
      [originalWorkspaceId,demoFixtures.workspace.name,originalWorkspaceName]);
    return originalWorkspaceId;
  });
}
