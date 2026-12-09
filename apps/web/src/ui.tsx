import { useEffect,useId,useRef,useState,type FormEvent,type ReactNode,type ButtonHTMLAttributes } from 'react';
import { CircleAlert,Grid2X2,Layers,Orbit,Mountain,Plus,Sparkles,X } from 'lucide-react';
import { permissions,type Activity,type Permission } from '@leadforge/shared';
import { RequestError } from './client';
export function Btn({className='',primary=false,...props}:ButtonHTMLAttributes<HTMLButtonElement>&{primary?:boolean}){
  return <button type="button" className={'btn '+(primary?'primary ':'')+className} {...props}/>;
}
export function Badge({children,tone='purple'}:{children:ReactNode;tone?:string}){
  return <span className={'badge '+tone}>{children}</span>;
}
export function Status({value}:{value:string}){
  const tone=({'Qualified':'green','Ready':'green','Approved':'green','Permitted':'green','Won':'green','Completed':'green','Complete':'green','Indexed':'green','Today':'blue','Failed':'red','Simulated':'green','Invalid':'red','Opted out':'red','Lost':'red','Overdue':'red','Duplicate':'gold','Needs review':'gold','Provisional':'gold','Archived':'gray','New':'blue'} as Record<string,string>)[value];
  return <Badge tone={tone}>{value}</Badge>;
}
export function Mark({name,size=''}:{name:string;size?:string}){
  const match=/horizon|arbor|peak/i.test(name)?0:/forma|frame|vesper|north/i.test(name)?1:/orbit|juniper|cove/i.test(name)?2:/atlas|beam|echo/i.test(name)?3:name.length%4;
  const Icon=[Layers,Grid2X2,Orbit,Mountain][match];
  return <span className={'mark tone-'+match+' '+size}><Icon size={size==='large'?31:20} aria-hidden/></span>;
}
export function Heading({title,sub,actions}:{title:ReactNode;sub?:ReactNode;actions?:ReactNode}){
  return <header className="page-heading"><div><h1>{title}</h1>{sub&&<p>{sub}</p>}</div>{actions&&<div className="actions">{actions}</div>}</header>;
}
export function Failure({error}:{error:unknown}){
  if(!error)return null;
  const message=error instanceof Error?error.message:String(error);
  return <div className="failure" role="alert"><CircleAlert size={16}/><span>{message}{error instanceof RequestError&&error.status>=500&&error.requestId&&<small> Request {error.requestId}</small>}</span></div>;
}
export function Loading(){return <div className="loading" role="status">Loading…</div>;}
export function Empty({children}:{children:ReactNode}){return <div className="empty">{children}</div>;}
export function Modal({title,sub,children,footer,onClose,wide=false,icon=true}:{title:string;sub?:ReactNode;children:ReactNode;footer?:ReactNode;onClose:()=>void;wide?:boolean;icon?:boolean}){
  const dialog=useRef<HTMLDialogElement>(null);
  const id=useId();
  useEffect(()=>{
    const trigger=document.activeElement as HTMLElement | null;
    const element=dialog.current;
    if(element&&!element.open) element.showModal();
    return ()=>{element?.close();if(trigger?.isConnected) trigger.focus();};
  },[]);
  return <dialog ref={dialog} className={'dialog '+(wide?'wide':'')} aria-labelledby={id}
    onCancel={event=>{event.preventDefault();onClose();}} onClick={event=>{if(event.target===event.currentTarget) {const rect=event.currentTarget.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom) onClose();}}}>
    <header className="dialog-head">{icon&&<span className="mark tone-0"><Sparkles size={23} aria-hidden/></span>}
      <button className="icon-button close-dialog" aria-label="Close dialog" onClick={onClose}><X size={20}/></button>
      <h2 id={id}>{title}</h2>{sub&&<p>{sub}</p>}</header>
    <div className="dialog-body">{children}</div>
    {footer&&<footer className="dialog-footer">{footer}</footer>}
  </dialog>;
}
export function Field({label,children}:{label:string;children:ReactNode}){return <label className="field"><span>{label}</span>{children}</label>;}
export function OutreachPermissionField({permission='Unknown'}:{permission?:Permission}){
  return <Field label="Outreach permission">{permission==='Opted out'
    ? <><Status value={permission}/><input type="hidden" name="permission" value={permission}/></>
    : <select name="permission" defaultValue={permission}><Options items={permissions}/></select>}
  </Field>;
}
export function FormModal({title,sub,onClose,submit='Save changes',onSubmit,children,wide=false}:{title:string;sub?:ReactNode;onClose:()=>void;submit?:string;onSubmit:(form:FormData)=>Promise<void>;children:ReactNode;wide?:boolean}){
  const formId=useId();
  const action=useAction();
  async function handle(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const values=new FormData(event.currentTarget);
    await action.run(()=>onSubmit(values));
  }
  return <Modal title={title} sub={sub} onClose={onClose} wide={wide} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn primary type="submit" form={formId} disabled={action.busy}>{action.busy?'Saving…':submit}</Btn></>}>
    <Failure error={action.error}/><form className="form-stack" id={formId} onSubmit={handle}>{children}</form>
  </Modal>;
}
export function useAction(){
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<unknown>(null);
  const busyRef=useRef(false);
  async function run<T>(operation:()=>Promise<T>){
    if(busyRef.current)return undefined;
    busyRef.current=true;setBusy(true);setError(null);
    try{return await operation();}
    catch(error){setError(error);return undefined;}
    finally{busyRef.current=false;setBusy(false);}
  }
  return {busy,error,run,clear:()=>setError(null)};
}
export function useRetryWait(until:number|undefined) {
  const [expired,setExpired]=useState<number>();
  useEffect(()=>{
    if(until===undefined||until<=Date.now()) return;
    const timer=window.setTimeout(()=>setExpired(until),Math.min(until-Date.now(),2147483647));
    return ()=>window.clearTimeout(timer);
  },[until]);
  return until!==undefined&&until!==expired&&until>Date.now();
}
export const value=(form:FormData,key:string)=>String(form.get(key)||'').trim();
export const dateLabel=(date:string,options?:Intl.DateTimeFormatOptions)=>new Intl.DateTimeFormat('en-US',{timeZone:'UTC',...(options||{month:'short',day:'numeric'})}).format(new Date(date.length===10?date+'T00:00:00Z':date));
export const activityTimeLabel=(item:Activity,timeZone:string)=>item.direction&&item.occurred_at?
  dateLabel(item.occurred_at,{timeZone,dateStyle:'medium',timeStyle:'short'}):dateLabel(item.date);
export const money=(amount:number,currency='USD')=>new Intl.NumberFormat('en-US',{style:'currency',currency,maximumFractionDigits:amount%1?2:0}).format(amount);
export function Options({items}:{items:readonly string[]}){return <>{items.map(item=><option key={item}>{item}</option>)}</>;}
export function NewButton({children,onClick}:{children:ReactNode;onClick:()=>void}){
  return <Btn primary onClick={onClick}><Plus size={16} aria-hidden/>{children}</Btn>;
}
export function download(name:string,contents:string,type:string){
  const uri=URL.createObjectURL(new Blob([contents],{type}));
  const anchor=document.createElement('a');anchor.href=uri;anchor.download=name;anchor.click();
  setTimeout(()=>URL.revokeObjectURL(uri),1000);
}
