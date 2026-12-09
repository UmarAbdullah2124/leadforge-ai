import { useState } from 'react';
import { useQuery,useQueryClient } from '@tanstack/react-query';
import { call,request,useAccount,useWorkspace } from '../client';
import { Badge,Btn,Failure,Field,FormModal,download,useAction,value } from '../ui';

interface Erasure {workspace_id:string;state:'Queued'|'Retrying'|'Failed'|'Complete';error:string|null}
const path='/privacy/workspaces';

export function WorkspaceErasureStatus() {
  const {session,localDemo}=useAccount();
  const query=useQueryClient(),key=[session.user.id,'workspace-erasure'];
  const [retry,setRetry]=useState<Erasure|null>(null);
  const requests=useQuery({queryKey:key,queryFn:()=>call<Erasure[]>(session.access_token,path),enabled:localDemo,
    refetchInterval:result=>result.state.data?.some(item=>item.state==='Queued'||item.state==='Retrying')?2000:false});
  const pending=requests.data?.find(item=>item.state!=='Complete');
  if(!pending) return null;
  return <aside className="notice" role="status">
    Workspace deletion <Badge tone="gray">{pending.state}</Badge>
    {pending.error&&<p>{pending.error}</p>}
    {pending.state==='Failed'&&<Btn onClick={()=>setRetry(pending)}>Retry workspace deletion</Btn>}
    {retry&&<FormModal title="Retry workspace deletion" submit="Confirm retry" onClose={()=>setRetry(null)} onSubmit={async form=>{
      await call(session.access_token,path+'/'+retry.workspace_id,request('DELETE',{confirmation:value(form,'confirmation'),confirmed:true}));
      await query.invalidateQueries({queryKey:key});
      setRetry(null);
    }}><Field label="Exact workspace name"><input name="confirmation" required maxLength={250}/></Field></FormModal>}
  </aside>;
}

export function AccountPrivacy() {
  const account=useAccount();
  const query=useQueryClient();
  const action=useAction();
  const [removing,setRemoving]=useState(false);
  if(!account.localDemo) return null;
  const token=account.session.access_token;
  return <section className="panel section">
    <h2>Account data</h2>
    <Failure error={action.error}/>
    <div className="actions"><Btn disabled={action.busy} onClick={()=>void action.run(async()=>{
      const data=await call<unknown>(token,'/privacy/account/export');
      download('leadforge-account.json',JSON.stringify(data,null,2),'application/json');
    })}>Export my account</Btn>
      <Btn onClick={()=>setRemoving(true)}>Delete my account</Btn></div>
    {removing&&<FormModal title="Permanently delete my account" submit="Delete my account permanently" onClose={()=>setRemoving(false)} onSubmit={async form=>{
      await call(token,'/privacy/account',request('DELETE',{confirmation:value(form,'confirmation'),confirmed:true}));
      setRemoving(false);
      query.removeQueries({queryKey:[account.session.user.id]});
      await account.auth.auth.signOut({scope:'local'});
    }}>
      <p>This erases your sign-in and private account data. In shared workspaces, other owners retain the CRM records and history. Transfer ownership or delete any workspace you own alone first.</p>
      <Field label="Your account email"><input name="confirmation" type="email" required autoComplete="off"/></Field>
    </FormModal>}
  </section>;
}

export function WorkspacePrivacy() {
  const account=useAccount();
  const w=useWorkspace();
  const query=useQueryClient();
  const action=useAction();
  const [removing,setRemoving]=useState(false);
  if(!account.localDemo||w.role!=='owner') return null;
  const target=path+'/'+w.id;
  return <section className="panel section">
    <h2>Workspace data</h2>
    <Failure error={action.error}/>
    <div className="actions"><Btn disabled={action.busy} onClick={()=>void action.run(async()=>{
      const data=await call<unknown>(account.session.access_token,target+'/export');
      download('leadforge-workspace.json',JSON.stringify(data,null,2),'application/json');
    })}>Export workspace data</Btn>
      <Btn onClick={()=>setRemoving(true)}>Delete workspace</Btn></div>
    {removing&&<FormModal title="Permanently delete workspace" sub={w.name} submit="Delete workspace permanently" onClose={()=>setRemoving(false)} onSubmit={async form=>{
      await call(account.session.access_token,target,request('DELETE',{confirmation:value(form,'confirmation'),confirmed:true}));
      setRemoving(false);
      await query.invalidateQueries({queryKey:[account.session.user.id,'workspace-erasure']});
      await query.invalidateQueries({queryKey:[account.session.user.id,'workspaces']});
    }}>
      <p>Members lose access immediately. The worker removes CRM records, documents, and queued work. Disconnect Google first if it is connected.</p>
      <Field label="Exact workspace name"><input name="confirmation" required maxLength={250}/></Field>
    </FormModal>}
  </section>;
}
