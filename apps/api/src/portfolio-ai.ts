import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { portfolioAssistantQuestions,portfolioKnowledgeQuestions,type KnowledgePassage,type Lead } from '@leadforge/shared';
import { demoFixtures,demoId } from '../../../scripts/demo-fixtures';
import { documentPassages } from '../../worker/src/document-text';
import { ApiError } from './domain';

export const portfolioDraftQuery=portfolioKnowledgeQuestions[0];
export const portfolioDocumentId=(w:string)=>demoId(w+':knowledge-service-guide');
export const portfolioReplyId=(w:string)=>demoId(w+':incoming-demo-proposal');
export const portfolioReply={lead:'horizon',title:'Re: Website redesign proposal',
  body:'Our budget is USD 12,000. We need a five-page website redesign before December 15. Could you send a proposal?'};
export const portfolioDocumentBytes=()=>readFile(resolve('docs/leadforge/fixtures/demo-agency-services.md'));
export const portfolioKnowledgeQuestion=(question:string)=>portfolioKnowledgeQuestions.find(value=>value===question);

export function requirePortfolioQuestion(question:string,assistant=false) {
  if(!(assistant?portfolioAssistantQuestions.find(value=>value===question):portfolioKnowledgeQuestion(question)))
    throw new ApiError(422,'PORTFOLIO_FIXTURES_ONLY','Choose a prepared question. The Gemini portfolio demo accepts fictional examples only.');
}

export function portfolioLead(w:string,lead:Lead) {
  const fixture=demoFixtures.leads.find(row=>demoId(w+':'+row.key)===lead.id);
  const brief=demoFixtures.briefs.find(row=>row.key===fixture?.brief);
  if(!fixture||!brief||lead.brief!==brief.text||lead.name!==fixture.contactName||lead.company!==fixture.company||lead.brief_ref!==brief.key)
    throw new ApiError(422,'PORTFOLIO_FIXTURES_ONLY','Choose an unchanged fictional example lead to use Gemini.');
  const confirmed={service:fixture.service,budget:fixture.budget,budgetMax:fixture.budget,currency:fixture.currency,timeline:fixture.timeline};
  const activities=demoFixtures.activities.filter(item=>item.lead===fixture.key).map(item=>({
    id:demoId(w+':'+item.key),lead_id:lead.id,title:item.title,body:item.body,source:item.source,source_ref:item.key,date:item.date,
  }));
  return {lead:{...lead,name:fixture.contactName,company:fixture.company,brief:brief.text,brief_ref:brief.key,confirmed},activities,demo:true};
}

export async function portfolioPassages(w:string,passages:KnowledgePassage[]) {
  if(!passages.length) return passages;
  const approved=documentPassages([{page:null,text:(await portfolioDocumentBytes()).toString('utf8')}]);
  return passages.filter(source=>source.documentId===portfolioDocumentId(w)&&approved[source.part-1]?.text===source.text);
}
