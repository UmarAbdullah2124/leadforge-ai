import type { Router } from 'express';
import { z } from 'zod';
import { decideAction } from '../assistant/actions';
import { answerAssistant,assistantHistory,assistantTurn } from '../assistant/turns';
import { param,requestKey,type Scoped } from '../http';
import { requestOnce } from '../domain';
import { trackAi } from '../services/ai-usage';
import { portfolioGemini } from '../demo';
import { requirePortfolioQuestion } from '../portfolio-ai';

export function assistantRoutes(router:Router,scope:Scoped) {
  router.get('/assistant/turns',scope(c=>assistantHistory(c)));
  router.get('/assistant/turns/:id',scope(c=>assistantTurn(c,param(c.req))));
  router.post('/ai/chat',scope(async c=>{
    const {question}=z.strictObject({question:z.string().trim().min(2).max(400)}).parse(c.req.body);
    if(portfolioGemini) requirePortfolioQuestion(question,true);
    const run=()=>trackAi({w:c.w,actor:c.actor},'assistant',()=>answerAssistant(c,question));
    if(c.req.get('Idempotency-Key')===undefined) return run();
    const key=requestKey(c.req);
    const turnId=await requestOnce(c.db,c.w,c.actor,'assistant:turn',key,{question},async()=>(await run()).id);
    return assistantTurn(c,turnId);
  }));
  router.post('/assistant/actions/:id',scope(c=>decideAction(c,param(c.req),c.req.body)));
}
