import {timingSafeEqual} from 'node:crypto';
import {wakePortfolioWorker} from '../apps/api/src/vercel-queue';

export async function POST(request:Request) {
  const token=process.env.LEADFORGE_CRON_SECRET??'';
  const incoming=Buffer.from(request.headers.get('authorization')??'');
  const expected=Buffer.from(`Bearer ${token}`);
  if(!/^[a-f0-9]{64}$/i.test(token)||incoming.length!==expected.length||!timingSafeEqual(incoming,expected)) {
    return new Response(null,{status:401});
  }
  try {
    await wakePortfolioWorker();
    return new Response(null,{status:202});
  } catch {
    console.error('portfolio_reconcile_wake_failed');
    return new Response(null,{status:503});
  }
}
