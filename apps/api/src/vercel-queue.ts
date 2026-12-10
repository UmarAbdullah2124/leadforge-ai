import { send } from '@vercel/queue';

export const portfolioTopic='leadforge-portfolio-work-v1';
const wakeWindowSeconds=5;

export async function wakePortfolioWorker() {
  await send(portfolioTopic,{version:1},{
    // Let writes in this window commit before the single wake-up is delivered.
    idempotencyKey:'wake:'+Math.floor(Date.now()/(wakeWindowSeconds*1000)),
    delaySeconds:wakeWindowSeconds,
    retentionSeconds:3600,
  });
}
