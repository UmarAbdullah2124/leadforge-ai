import { send } from '@vercel/queue';

export const portfolioTopic='leadforge-portfolio-work-v1';

export async function wakePortfolioWorker() {
  await send(portfolioTopic,{version:1},{
    idempotencyKey:'wake:'+Math.floor(Date.now()/5000),
    retentionSeconds:3600,
  });
}
