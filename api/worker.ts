import { handleCallback } from '@vercel/queue';

process.env.LEADFORGE_SERVERLESS='true';
process.env.DATABASE_URL=process.env.LEADFORGE_WORKER_DATABASE_URL;

const consume=handleCallback<{version:number}>(async message=>{
  if(message?.version!==1) return;
  const {assertHostedRuntime}=await import('../apps/api/src/demo');
  assertHostedRuntime('worker');
  const {drainPortfolioWork}=await import('../apps/worker/src/vercel-drain');
  await drainPortfolioWork();
},{retry:(_error,metadata)=>metadata.deliveryCount>=5?{acknowledge:true}:{afterSeconds:Math.min(120,2**metadata.deliveryCount*5)}});

export const POST=consume;
