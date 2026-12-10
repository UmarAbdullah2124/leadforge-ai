import { lazy,Suspense,useEffect,useState,type ReactNode } from 'react';
import { Bell,BookOpen,ChartNoAxesColumnIncreasing,ChevronDown,CircleHelp,ContactRound,Grid2X2,Inbox,Kanban,LayoutGrid,ListTodo,LogOut,Menu,Search,Settings,Sparkles,UsersRound,Workflow } from 'lucide-react';
import { Link,NavLink,Navigate,Route,Routes,useLocation,useNavigate } from 'react-router-dom';
import { useQuery,useQueryClient } from '@tanstack/react-query';
import type { Session,SupabaseClient } from '@supabase/supabase-js';
import { useForm } from 'react-hook-form';
import type { Lead,Workspace } from '@leadforge/shared';
import { Account,ActiveWorkspace,call,connect,type DirectStorage,enterPublicDemo,hasRemoteApi,RequestError,request,useAccount,useData,useWorkspace } from './client';
import { Btn,Empty,Failure,Field,FormModal,Loading,Modal,useAction,value } from './ui';
import { AccountPrivacy,WorkspaceErasureStatus } from './views/privacy';
const Dashboard=lazy(()=>import('./views/dashboard').then(m=>({default:m.Dashboard})));
const Reports=lazy(()=>import('./views/reports').then(m=>({default:m.Reports})));
const LeadList=lazy(()=>import('./views/leads').then(m=>({default:m.LeadList})));
const LeadProfile=lazy(()=>import('./views/leads').then(m=>({default:m.LeadProfile})));
const Pipeline=lazy(()=>import('./views/pipeline').then(m=>({default:m.Pipeline})));
const Tasks=lazy(()=>import('./views/workspace').then(m=>({default:m.Tasks})));
const Directory=lazy(()=>import('./views/workspace').then(m=>({default:m.Directory})));
const InboxView=lazy(()=>import('./views/workspace').then(m=>({default:m.InboxView})));
const SettingsView=lazy(()=>import('./views/workspace').then(m=>({default:m.SettingsView})));
const Knowledge=lazy(()=>import('./views/extensions').then(m=>({default:m.Knowledge})));
const Automations=lazy(()=>import('./views/automation').then(m=>({default:m.Automations})));
const Assistant=lazy(()=>import('./views/assistant').then(m=>({default:m.Assistant})));

const sales=[
  ['/dashboard','Overview',LayoutGrid],['/leads','Leads',UsersRound],['/contacts','Contacts',ContactRound],
  ['/companies','Companies',Grid2X2],['/pipeline','Pipeline',Kanban],['/inbox','Inbox',Inbox],['/tasks','Tasks',ListTodo],
] as const;
const intelligence=[
  ['/assistant','AI assistant',Sparkles],['/knowledge','Knowledge base',BookOpen],
  ['/automations','Automations',Workflow],['/reports','Reports',ChartNoAxesColumnIncreasing],
] as const;
const initials=(name:string)=>name.split(/\s+/).slice(0,2).map(word=>word[0]).join('').toUpperCase();
function Brand(){return <div className="brand"><img src="/leadforge-mark.svg" alt=""/><strong>LeadForge</strong><span>AI</span></div>;}
function PortfolioEntry({auth,expired=false,portfolioGemini=false}:{auth:SupabaseClient;expired?:boolean;portfolioGemini?:boolean}) {
  const action=useAction();
  const [adult,setAdult]=useState(false);
  return <main className="access"><div className="panel access-panel">
    <Brand/><h1>{expired?'Your demo session has ended':'LeadForge AI'}</h1>
    <p>Explore a sales CRM with lead qualification, a knowledge base, and workflow automation. Developed by Umar Abdullah.</p>
    {portfolioGemini?<>
      <p>This professional portfolio demo uses live Google Gemini and semantic search on prepared fictional examples. Email delivery is simulated.</p>
      <p>Use fictional data only. Google may use inputs and outputs from Gemini’s free tier to improve its services. <a href="https://aistudio.google.com/docs/terms" target="_blank" rel="noreferrer">Gemini terms</a></p>
      <label className="check"><input type="checkbox" checked={adult} onChange={event=>setAdult(event.target.checked)}/> I am 18 or older and am using this professional demo from a supported region.</label>
    </>:<p>Your temporary workspace starts with fictional records. Use sample data only. AI and email delivery are simulated.</p>}
    <Failure error={action.error}/>
    <Btn primary disabled={action.busy||portfolioGemini&&!adult} onClick={()=>void action.run(()=>enterPublicDemo(auth,portfolioGemini&&adult))}>
      {action.busy?'Preparing your workspace…':'Explore interactive demo'}
    </Btn>
    {action.busy&&<p role="status">Preparing your workspace</p>}
  </div></main>;
}
type AuthMode='signin'|'signup'|'forgot'|'reset';
function Access({auth,localDemo,hostedDemo,mode,setMode}:{auth:SupabaseClient;localDemo:boolean;hostedDemo:boolean;mode:AuthMode;setMode:(mode:AuthMode)=>void}){
  const action=useAction();
  const [message,setMessage]=useState('');
  const {register,handleSubmit}=useForm<{email:string;password:string;name:string}>({
    defaultValues:{email:'',password:'',name:''},
  });
  const signup=mode==='signup';
  const title={signin:'Sign in',signup:'Create an account',forgot:'Reset your password',reset:'Set a new password'}[mode];
  async function submit({email:address,password,name}:{email:string;password:string;name:string}){
    setMessage('');
    await action.run(async()=>{
      if(mode==='signin'){const {error}=await auth.auth.signInWithPassword({email:address,password});if(error)throw error;}
      if(mode==='signup'){
        const {error}=await auth.auth.signUp({email:address,password,options:{data:{name:name.trim()},emailRedirectTo:window.location.origin+'/'}});if(error)throw error;
        setMessage('Check your inbox for a verification link.'+(localDemo?' Test messages are in Mailpit.':''));
      }
      if(mode==='forgot'){
        const {error}=await auth.auth.resetPasswordForEmail(address,{redirectTo:window.location.origin+'/'});if(error)throw error;
        setMessage('If this address has an account, a reset link is on its way.');
      }
      if(mode==='reset'){
        const {error}=await auth.auth.updateUser({password});if(error)throw error;
        setMode('signin');
      }
    });
  }
  async function exploreDemo(){
    setMessage('');
    await action.run(async()=>{
      const {error}=await auth.auth.signInWithPassword({email:'umar.demo@example.test',password:'LeadForge-demo-2026!'});
      if(error)throw error;
    });
  }
  function switchMode(next:AuthMode){setMessage('');action.clear();setMode(next);}
  return <main className="access">
    <div className="panel access-panel">
      <Brand/><h1>{title}</h1>{hostedDemo&&<p>Invite-only demo. Use the email and password supplied by the demo operator.</p>}<Failure error={action.error}/>{message&&<p role="status" className="notice">{message}</p>}
      <form className="form-stack" onSubmit={handleSubmit(submit)}>
        {signup&&<Field label="Full name"><input {...register('name')} required autoComplete="name"/></Field>}
        {mode!=='reset'&&<Field label="Email"><input type="email" {...register('email')} required autoComplete="email"/></Field>}
        {mode!=='forgot'&&<Field label="Password"><input type="password" {...register('password')} required minLength={mode==='signin'?1:8} autoComplete={mode==='signin'?'current-password':'new-password'}/></Field>}
        <Btn primary type="submit" disabled={action.busy}>{action.busy?'Please wait…':title}</Btn>
      </form>
      {mode==='signin'&&!hostedDemo?<div className="auth-links"><button onClick={()=>switchMode('signup')}>Create an account</button><button onClick={()=>switchMode('forgot')}>Forgot password?</button></div>
        :mode!=='reset'&&!hostedDemo&&<button className="text-button" onClick={()=>switchMode('signin')}>Back to sign in</button>}
      {localDemo&&mode==='signin'&&<section className="demo-signin" aria-label="Interactive demo">
        <Btn disabled={action.busy} onClick={()=>void exploreDemo()}>Explore interactive demo</Btn>
      </section>}
    </div>
  </main>;
}
export function App(){
  const connection=useQuery({queryKey:['connection'],queryFn:connect,
    retry:hasRemoteApi?5:false,retryDelay:attempt=>Math.min(2000*2**attempt,15_000)});
  const [session,setSession]=useState<Session|null|undefined>();
  const [mode,setMode]=useState<AuthMode>('signin');
  const auth=connection.data?.auth;
  useEffect(()=>{
    if(!auth)return;
    const {data}=auth.auth.onAuthStateChange((event,current)=>{
      setSession(current);if(event==='PASSWORD_RECOVERY')setMode('reset');
    });
    return ()=>data.subscription.unsubscribe();
  },[auth]);
  if(connection.error)return <main className="access"><div className="panel access-panel">
    <h1>Connection unavailable</h1><Failure error={connection.error}/>
    <Btn primary disabled={connection.isFetching} onClick={()=>void connection.refetch()}>Retry connection</Btn>
  </div></main>;
  if(!auth||session===undefined)return <main className="access"><div className="access-panel">
    <Loading/>{!auth&&hasRemoteApi&&<p role="status">Connecting to the demo. A cold start can take about a minute.</p>}
  </div></main>;
  const hostedDemo=!!connection.data?.hostedDemo;
  const localDemo=!!connection.data?.localDemo;
  const publicDemo=!!connection.data?.publicDemo;
  const portfolioGemini=!!connection.data?.portfolioGemini;
  if(publicDemo&&!session)return <PortfolioEntry auth={auth} portfolioGemini={portfolioGemini}/>;
  if(!session||(!hostedDemo&&mode==='reset'))return <Access auth={auth} localDemo={localDemo} hostedDemo={hostedDemo} mode={hostedDemo?'signin':mode} setMode={setMode}/>;
  return <SignedIn key={session.user.id} session={session} auth={auth} localDemo={localDemo} hostedDemo={hostedDemo} publicDemo={publicDemo} portfolioGemini={portfolioGemini} storage={connection.data?.storage}/>;
}

function NewWorkspace({onClose,onCreate}:{onClose:()=>void;onCreate:(id:string)=>void}){
  const {session}=useAccount();
  return <FormModal title="Create workspace" submit="Create workspace" onClose={onClose} onSubmit={async form=>{
    const item=await call<{id:string}>(session.access_token,'/workspaces',request('POST',{name:value(form,'name'),timezone:value(form,'timezone')}));
    onCreate(item.id);
  }}><Field label="Workspace name"><input name="name" required maxLength={120}/></Field>
    <Field label="Timezone"><input name="timezone" defaultValue={Intl.DateTimeFormat().resolvedOptions().timeZone} required/></Field></FormModal>;
}
function SignedIn({session,auth,localDemo,hostedDemo,publicDemo,portfolioGemini,storage}:{session:Session;auth:SupabaseClient;localDemo:boolean;hostedDemo:boolean;publicDemo:boolean;portfolioGemini:boolean;storage?:DirectStorage}){
  const query=useQueryClient();
  const navigate=useNavigate();
  const [selected,setSelected]=useState(()=>localStorage.getItem('leadforge-workspace:'+session.user.id)||'');
  const [creating,setCreating]=useState(false);
  const [invite,setInvite]=useState(()=>hostedDemo?null:new URLSearchParams(window.location.search).get('invite'));
  const action=useAction();
  const expiredSession=(error:unknown)=>publicDemo&&error instanceof RequestError&&error.status===401;
  const workspaces=useQuery({queryKey:[session.user.id,'workspaces'],queryFn:()=>call<Workspace[]>(session.access_token,'/workspaces'),
    retry:(attempt,error)=>!expiredSession(error)&&attempt<3});
  const list=workspaces.data||[];
  const w=list.find(item=>item.id===selected)||list[0];
  const expiresAt=w?.expiresAt;
  const refreshWorkspaces=workspaces.refetch;
  useEffect(()=>{
    if(!expiresAt)return;
    const timeout=window.setTimeout(()=>void refreshWorkspaces(),Math.max(0,Date.parse(expiresAt)-Date.now()+500));
    return ()=>window.clearTimeout(timeout);
  },[expiresAt,refreshWorkspaces]);
  if(publicDemo&&(workspaces.isSuccess&&!w||expiredSession(workspaces.error)))return <PortfolioEntry auth={auth} expired portfolioGemini={portfolioGemini}/>;
  function choose(id:string){setSelected(id);localStorage.setItem('leadforge-workspace:'+session.user.id,id);navigate('/dashboard');}
  async function created(id:string){await workspaces.refetch();choose(id);setCreating(false);}
  return <Account.Provider value={{auth,session,localDemo,hostedDemo,publicDemo,portfolioGemini,storage,logout:()=>{void auth.auth.signOut({scope:'local'}).then(()=>{query.removeQueries({queryKey:[session.user.id]});navigate('/dashboard',{replace:true});});},selectWorkspace:choose}}>
    {workspaces.isPending?<Loading/>:workspaces.error?<Failure error={workspaces.error}/>:w?
      <ActiveWorkspace.Provider value={w}><Shell key={w.id} list={list} create={()=>setCreating(true)}/></ActiveWorkspace.Provider>
      :<main className="access"><div className="panel access-panel"><Brand/><h1>{hostedDemo?'Demo access pending':'Your sales workspace'}</h1>
        <p>{hostedDemo?'Ask the demo operator to finish setting up your workspace.':'Create a workspace or accept an invitation to get started.'}</p>
        {!hostedDemo&&<Btn primary onClick={()=>setCreating(true)}>Create workspace</Btn>}<Btn onClick={()=>void auth.auth.signOut()}>Sign out</Btn>
        <WorkspaceErasureStatus/><AccountPrivacy/></div></main>}
    {creating&&<NewWorkspace onClose={()=>setCreating(false)} onCreate={id=>void created(id)}/>}
    {invite&&<Modal title="Workspace invitation" onClose={()=>setInvite(null)} footer={<Btn primary disabled={action.busy} onClick={()=>void action.run(async()=>{
      const item=await call<{id:string}>(session.access_token,'/invitations/accept',request('POST',{token:invite}));setInvite(null);await created(item.id);
    })}>Accept invitation</Btn>}><Failure error={action.error}/><p>Join the workspace as {session.user.email}.</p></Modal>}
  </Account.Provider>;
}
function Shell({list,create}:{list:Workspace[];create:()=>void}){
  const w=useWorkspace();
  const {session,hostedDemo,publicDemo,portfolioGemini,logout,selectWorkspace}=useAccount();
  const [menu,setMenu]=useState(false);
  const [switcher,setSwitcher]=useState(false);
  const [profile,setProfile]=useState(false);
  const [searchMenu,setSearchMenu]=useState(false);
  const [notices,setNotices]=useState(false);
  const [search,setSearch]=useState('');
  const navigate=useNavigate();
  const location=useLocation();
  const page=location.pathname.split('/')[1];
  const label=[...sales,...intelligence].find(([url])=>url==='/'+page)?.[1]||'Settings';
  const name=String(session.user.user_metadata.name||session.user.email||'Account');
  const searchResults=useData<{items:Lead[]}>('/leads?limit=6&q='+encodeURIComponent(search),search.trim().length>1&&searchMenu);
  const changes=useData<{id:string;title:string;href:string}[]>('/notifications',notices);
  const notifications=useData<{overdue:number;today:number}>('/reports/summary',notices);
  function closeSearch(){setSearchMenu(false);setSearch('');}
  function navGroup(items:typeof sales|typeof intelligence,heading:string){
    return <div className="nav-group"><p>{heading}</p>{items.map(([to,text,Icon])=><NavLink key={to} to={to} onClick={()=>setMenu(false)}><Icon size={17} aria-hidden/>{text}</NavLink>)}</div>;
  }
  function sideContent():ReactNode{return <>
    <Link className="brand-link" to="/dashboard" onClick={()=>setMenu(false)}><Brand/></Link>
    <div className="workspace-box">
      <button aria-expanded={switcher} onClick={()=>setSwitcher(!switcher)} className="workspace-trigger"><span className="initials workspace-initials">{initials(w.name)}</span>
        <span><strong>{w.name}</strong><small>Sales workspace</small></span><ChevronDown size={15} className="switch-chevron"/></button>
      {switcher&&<div className="popover workspace-popover">{list.map(item=><button key={item.id} onClick={()=>{setSwitcher(false);setMenu(false);selectWorkspace(item.id);}}>{item.name}{item.id===w.id?' ✓':''}</button>)}
        {!hostedDemo&&<button onClick={()=>{setSwitcher(false);setMenu(false);create();}}>Create workspace</button>}</div>}
    </div>
    {menu&&<form className="mobile-search" onSubmit={event=>{event.preventDefault();setMenu(false);navigate('/leads?q='+encodeURIComponent(search));closeSearch();}}><input aria-label="Search workspace" placeholder="Search workspace..." value={search} onChange={event=>setSearch(event.target.value)}/><Btn type="submit">Search</Btn></form>}
    <nav aria-label="Workspace navigation">{navGroup(sales,'Workspace')}{navGroup(intelligence,'Intelligence')}</nav>
    <div className="sidebar-user">
      {profile&&<div className="popover user-popover"><Link to="/settings" onClick={()=>{setProfile(false);setMenu(false);}}><Settings size={16}/>Settings</Link><button onClick={logout}><LogOut size={16}/>Sign out</button></div>}
      <button className="user-trigger" onClick={()=>setProfile(!profile)} aria-expanded={profile}><span className="initials user-initials">{initials(name)}</span>
        <span><strong>{name}</strong><small>{w.role==='owner'?'Workspace owner':w.role==='manager'?'Workspace manager':'Representative'}</small></span></button>
    </div>
  </>;}
  return <div className="shell">
    <a href="#main-content" className="skip-link" onClick={event=>{event.preventDefault();document.getElementById('main-content')?.focus();}}>Skip to main content</a>
    <aside className="sidebar">{sideContent()}</aside>
    {menu&&<Modal title="Workspace menu" icon={false} onClose={()=>{setMenu(false);setProfile(false);setSwitcher(false);}}><div className="mobile-navigation">{sideContent()}</div></Modal>}
    <div className="workspace-main">
      <header className="topbar">
        <button className="icon-button menu-toggle" aria-label="Open workspace menu" aria-expanded={menu} onClick={()=>setMenu(true)}><Menu size={22}/></button>
        <div className="crumb"><span>Workspace</span><span className="slash">/</span>{page==='leads'&&location.pathname!=='/leads'?<><Link to="/leads">Leads</Link><span className="slash">/</span><b>Lead profile</b></>:<b>{label}</b>}</div>
        <div className="top-actions">
          <form className="global-search" onSubmit={event=>{event.preventDefault();navigate('/leads?q='+encodeURIComponent(search));closeSearch();}}>
            <Search size={15} aria-hidden/><input aria-label="Search workspace" value={search} placeholder="Search workspace..." onChange={e=>{setSearch(e.target.value);setSearchMenu(true);}} onFocus={()=>setSearchMenu(true)} onKeyDown={e=>{if(e.key==='Escape')closeSearch();}}/>
            {searchMenu&&search.trim().length>1&&<div className="popover search-results">
              <Failure error={searchResults.error}/>{searchResults.isPending?<Loading/>:searchResults.data?.items.length?searchResults.data.items.map(lead=><Link key={lead.id} to={'/leads/'+lead.id} onClick={closeSearch}>{lead.company}<small>{lead.name}</small></Link>):<p>No leads match.</p>}
              <button type="submit">Search all leads</button>
            </div>}
          </form>
          <div className="notice-trigger"><button className="icon-button" aria-label="Notifications" aria-expanded={notices} onClick={()=>setNotices(!notices)}><Bell size={19}/></button>
            {notices&&<div className="popover notice-popover"><b>Follow-up notifications</b><Failure error={notifications.error}/>
              {notifications.data&&<><Link to="/tasks?filter=Overdue" onClick={()=>setNotices(false)}>{notifications.data.overdue} overdue tasks</Link>
                <Link to="/tasks?filter=Today" onClick={()=>setNotices(false)}>{notifications.data.today} tasks due today</Link></>}
              {changes.data?.map(item=><Link key={item.id} to={item.href} onClick={()=>setNotices(false)}>{item.title}</Link>)}</div>}
          </div>
        </div>
      </header>
      <main className="content" id="main-content" tabIndex={-1}>
        <WorkspaceErasureStatus/>
        {hostedDemo&&<div className="notice">{publicDemo?'Temporary demo workspace':'Private demo'} · Fictional records · {portfolioGemini?'Live Gemini and embeddings':'AI sample output'} · Simulated email</div>}
        <Suspense fallback={<Loading/>}><Routes>
          <Route path="/dashboard" element={<Dashboard/>}/><Route path="/leads" element={<LeadList/>}/><Route path="/leads/:id" element={<LeadProfile/>}/>
          <Route path="/pipeline" element={<Pipeline/>}/><Route path="/tasks" element={<Tasks/>}/>
          <Route path="/contacts" element={<Directory kind="contacts"/>}/><Route path="/companies" element={<Directory kind="companies"/>}/>
          <Route path="/inbox" element={<InboxView/>}/><Route path="/reports" element={<Reports/>}/><Route path="/settings" element={<SettingsView/>}/>
          <Route path="/knowledge" element={<Knowledge/>}/><Route path="/assistant" element={<Assistant/>}/>
          <Route path="/automations" element={<Automations/>}/>
          <Route path="/" element={<Navigate to="/dashboard" replace/>}/>
          <Route path="*" element={<Empty><CircleHelp size={18}/> This page is unavailable. <Link to="/dashboard">Open overview</Link></Empty>}/>
        </Routes></Suspense>
      </main>
    </div>
  </div>;
}
