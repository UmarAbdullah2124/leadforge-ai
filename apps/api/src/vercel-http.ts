import type {IncomingMessage,ServerResponse} from 'node:http';
import { waitUntil } from '@vercel/functions';
import { wakePortfolioWorker } from './vercel-queue';

process.env.LEADFORGE_SERVERLESS='true';
process.env.DATABASE_URL=process.env.LEADFORGE_API_DATABASE_URL;

const app=import('./demo').then(async({assertHostedRuntime})=>{
  assertHostedRuntime('web');
  const {createApp}=await import('./http');
  return createApp();
});

export default async function handler(req:IncomingMessage,res:ServerResponse) {
  const {pathname}=new URL(req.url??'/','http://localhost');
  if(!pathname.startsWith('/api/v1/')) {res.statusCode=404;res.end();return;}
  if(['POST','PUT','PATCH','DELETE'].includes(req.method??'')) {
    const completion=new Promise<boolean>(resolve=>{
      res.once('finish',()=>resolve(res.statusCode>=200&&res.statusCode<300));
      res.once('close',()=>resolve(false));
    });
    waitUntil(completion.then(ok=>ok?wakePortfolioWorker():undefined).catch(()=>console.error('portfolio_queue_wake_failed')));
  }
  (await app)(req,res);
}
