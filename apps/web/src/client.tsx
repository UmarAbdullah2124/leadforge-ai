import { createContext,useContext } from 'react';
import { useQuery,useQueryClient } from '@tanstack/react-query';
import { createClient,type Session,type SupabaseClient } from '@supabase/supabase-js';
import type { DocumentVisibility, KnowledgeReference, Workspace } from '@leadforge/shared';
export const hasRemoteApi=!!import.meta.env.VITE_API_ORIGIN;
export const root=(import.meta.env.VITE_API_ORIGIN||'').replace(/\/$/,'')+'/api/v1';

export class RequestError extends Error {
  constructor(public status:number,public code:string,message:string,public requestId?:string,public retryAt?:number){super(message);}
}
export async function call<T>(token:string,path:string,options:RequestInit={}) {
  const headers=new Headers(options.headers);
  if(token) headers.set('Authorization','Bearer '+token);
  if(options.body) headers.set('Content-Type','application/json');
  const response=await fetch(root+path,{...options,headers});
  if(response.ok&&response.headers.get('Content-Type')?.startsWith('text/csv')) return await response.text() as T;
  const result=await response.json().catch(()=>null);
  if(!response.ok) {
    const wait=result?.error?.retryAfterSeconds??Number(response.headers.get('Retry-After'));
    const retryAt=typeof wait==='number'&&Number.isFinite(wait)&&wait>0?Date.now()+wait*1000:undefined;
    throw new RequestError(response.status,result?.error?.code||'UNAVAILABLE',result?.error?.message||'The API is unavailable. Try again.',
      result?.error?.requestId,retryAt);
  }
  return result as T;
}
export function request(method:string,data?:unknown,key?:string):RequestInit {
  return {method,body:data===undefined?undefined:JSON.stringify(data),headers:key?{'Idempotency-Key':key}:undefined};
}
export async function enterPublicDemo(auth:SupabaseClient,adult?:boolean) {
  const tokens=await call<{access_token:string;refresh_token:string}>('','/demo/sessions',request('POST',adult?{adult:true}:{}));
  const {error}=await auth.auth.setSession(tokens);
  if(error) throw error;
}
export function knowledgeHref(source: KnowledgeReference) {
  const params=new URLSearchParams({document:source.documentId,part:String(source.part)});
  if(source.revision) params.set('revision',source.revision);
  return '/knowledge?'+params;
}
export function knowledgeLabel(source: KnowledgeReference) {
  return [source.name,source.page==null?null:'Page '+source.page,'Passage '+source.part].filter(Boolean).join(' · ');
}
export async function connect() {
  const unavailable=()=>new Error(hasRemoteApi
    ? 'The demo API may still be starting. Wait a moment and retry the connection.'
    : 'Start the LeadForge API to connect.');
  const response=await fetch(root+'/config',hasRemoteApi?{signal:AbortSignal.timeout(15_000)}:undefined)
    .catch(()=>{throw unavailable();});
  if(!response.ok||!response.headers.get('Content-Type')?.includes('application/json')) throw unavailable();
  const settings=await response.json() as {localDemo:boolean;hostedDemo?:boolean;publicDemo?:boolean;portfolioGemini?:boolean;directUploads?:boolean;authUrl?:string;authKey?:string};
  const url=settings.hostedDemo ? settings.authUrl : import.meta.env.VITE_SUPABASE_URL || window.location.origin;
  const key=settings.hostedDemo ? settings.authKey : import.meta.env.VITE_SUPABASE_ANON_KEY || settings.authKey;
  if(!url||!key) throw new Error('Supabase Auth is disconnected. Configure the frontend URL and publishable key.');
  return {auth:createClient(url,key),localDemo:settings.localDemo,hostedDemo:!!settings.hostedDemo,publicDemo:!!settings.publicDemo,
    portfolioGemini:!!settings.portfolioGemini,storage:settings.directUploads?{url,key}:undefined};
}
export type DirectStorage={url:string;key:string};
export const Account=createContext<{auth:SupabaseClient;session:Session;localDemo:boolean;hostedDemo:boolean;publicDemo:boolean;portfolioGemini:boolean;storage?:DirectStorage;logout:()=>void;selectWorkspace:(id:string)=>void}>(null!);
export const ActiveWorkspace=createContext<Workspace>(null!);
export function useAccount(){return useContext(Account);}
export function useWorkspace(){return useContext(ActiveWorkspace);}
export function useWorkspaceApi(){
  const w=useWorkspace();
  const {session,storage}=useAccount();
  const query=useQueryClient();
  const prefix='/workspaces/'+w.id;
  const keys=[session.user.id,w.id];
  return {
    w,keys, fetch:<T,>(path:string,options?:RequestInit)=>call<T>(session.access_token,prefix+path,options),
    uploadDocument:async(file:File,visibility:DocumentVisibility,onProgress:(value:number)=>void)=>{
      const send=(url:string,headers:Record<string,string>)=>new Promise<{id:string;duplicate:boolean}>((resolve,reject)=>{
        const xhr=new XMLHttpRequest();
        xhr.open('POST',url);
        xhr.responseType='json';
        xhr.timeout=60000;
        xhr.setRequestHeader('Authorization','Bearer '+session.access_token);
        for(const [name,value] of Object.entries(headers))xhr.setRequestHeader(name,value);
        xhr.upload.onprogress=event=>{if(event.lengthComputable) onProgress(Math.round(event.loaded/event.total*100));};
        xhr.onload=()=>{
          if(xhr.status>=200&&xhr.status<300) resolve(xhr.response);
          else reject(new RequestError(xhr.status,xhr.response?.error?.code,xhr.response?.error?.message||'The upload could not be completed.'));
        };
        xhr.onerror=xhr.ontimeout=()=>reject(new Error('The upload was interrupted. Try again.'));
        xhr.send(file);
      });
      if(!storage) return send(root+prefix+'/documents',{
        'Content-Type':'application/octet-stream','X-Document-Name':encodeURIComponent(file.name),'X-Document-Visibility':visibility,
      });
      const target=await call<{id:string;bucket:string;path:string;mediaType:string}>(session.access_token,prefix+'/document-uploads',
        request('POST',{name:file.name,bytes:file.size,visibility}));
      const path=[target.bucket,...target.path.split('/')].map(encodeURIComponent).join('/');
      try {
        await send(storage.url.replace(/\/$/,'')+'/storage/v1/object/'+path,
          {apikey:storage.key,'Content-Type':target.mediaType,'x-upsert':'false'});
      } catch(error) {
        await call(session.access_token,prefix+'/documents/'+target.id,request('DELETE')).catch(()=>{});
        throw error;
      }
      return call<{id:string;duplicate:boolean}>(session.access_token,prefix+'/document-uploads/'+target.id+'/complete',request('POST',{}));
    },
    refresh:()=>query.invalidateQueries({queryKey:keys}),
  };
}
export function useData<T>(path:string,enabled=true,staleTime?:number){
  const api=useWorkspaceApi();
  return useQuery({queryKey:[...api.keys,path],queryFn:()=>api.fetch<T>(path),enabled,...(staleTime===undefined?{}:{staleTime})});
}
