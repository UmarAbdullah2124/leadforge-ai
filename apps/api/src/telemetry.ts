type Fields=Record<string,string|number|boolean|null|undefined>;
export function logEvent(event:string,fields:Fields={}) {
  if(process.env.NODE_ENV==='test'&&process.env.LOG_LEVEL!=='info') return;
  process.stdout.write(JSON.stringify({time:new Date().toISOString(),event,...fields})+'\n');
}

export function errorCode(error:unknown) {
  const code=error&&typeof error==='object'&&'code' in error?error.code:undefined;
  return typeof code==='string'&&/^[A-Z0-9_]{2,40}$/.test(code)?code:'UNEXPECTED';
}

export function requestLimits(limit:number) {
  const window=new Map<string,number>();
  let expires=Date.now()+60000;
  return (key:string)=>{
    const now=Date.now();
    if(now>=expires) {window.clear();expires=now+60000;}
    if(window.size>=10000&&!window.has(key)) return false;
    const count=(window.get(key)||0)+1;
    window.set(key,count);
    return count<=limit;
  };
}
