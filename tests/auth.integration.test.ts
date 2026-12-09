import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { expect,it } from 'vitest';
import { localAuthUrl,localToken } from '../apps/api/src/auth';

const origin=process.env.APP_ORIGIN||'http://localhost:5173';
const auth=origin+'/auth/v1';
const mail=(process.env.MAILPIT_URL||'http://127.0.0.1:58025')+'/api/v1';
const post=(url:string,data:unknown)=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});

async function getLink(email:string,type:string){
  let result='';
  await expect.poll(async()=>{
    const {messages}=await (await fetch(mail+'/messages')).json() as {messages:{ID:string;To:{Address:string}[]}[]};
    for(const item of messages.filter(item=>item.To?.some(to=>to.Address===email))){
      const message=await (await fetch(mail+'/message/'+item.ID)).json() as {HTML:string};
      const links=message.HTML.match(/https?:\/\/[^"'\s<>]+\/auth\/v1\/verify\?[^"'\s<>]+/g)||[];
      const match=links.find(link=>link.includes('type='+type));
      if(match){result=match.replaceAll('&amp;','&');break;}
    }
    return Boolean(result);
  },{timeout:6000,interval:250}).toBe(true);
  return result;
}

it('verifies a signup and resets its password using local Supabase Auth and Mailpit',async()=>{
  const email='qa-'+randomUUID().slice(0,12)+'@example.test';
  const password='LeadForge-test-'+randomUUID();
  const redirect='?redirect_to='+encodeURIComponent(origin+'/');
  const signIn=(password:string)=>post(auth+'/token?grant_type=password',{email,password});
  const signup=await post(auth+'/signup'+redirect,{email,password,data:{name:'QA Authentication'}});
  expect(signup.ok).toBe(true);
  const signupResult=await signup.json() as {id?:string;user?:{id:string}};
  const id=signupResult.id||signupResult.user?.id;
  expect(id).toBeDefined();
  try {
    expect((await signIn(password)).ok).toBe(false);
    const verify=await fetch(await getLink(email,'signup'),{redirect:'manual'});
    expect(verify.headers.get('location')?.includes('access_token')).toBe(true);
    expect((await signIn(password)).ok).toBe(true);
    await new Promise(resolve=>setTimeout(resolve,1100));
    expect((await post(auth+'/recover'+redirect,{email})).ok).toBe(true);
    const recovered=await fetch(await getLink(email,'recovery'),{redirect:'manual'});
    const fragment=recovered.headers.get('location')?.split('#')[1]||'';
    const token=new URLSearchParams(fragment).get('access_token');
    expect(Boolean(token)).toBe(true);
    const nextPassword=password+'!';
    const update=await fetch(auth+'/user',{method:'PUT',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({password:nextPassword})});
    expect(update.ok).toBe(true);
    expect((await signIn(nextPassword)).ok).toBe(true);
  } finally {
    if(id) await fetch(localAuthUrl+'/admin/users/'+id,{method:'DELETE',headers:{Authorization:'Bearer '+localToken('service_role')}});
  }
});
