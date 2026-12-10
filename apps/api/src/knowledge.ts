import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { KnowledgeAnswer, KnowledgePassage } from '@leadforge/shared';
import { rows } from './db';
import { noteProviderUsage,trackAi,type UsageContext } from './services/ai-usage';
import { ApiError } from './domain';
import { geminiChatEndpoint,geminiEmbeddingEndpoint,invalidProviderResponse,ProviderRequestError } from './provider-json';
import { requestProviderJson } from './provider-request';
import { portfolioGemini } from './demo';
import { portfolioDocumentId,portfolioKnowledgeQuestion,portfolioPassages } from './portfolio-ai';

export const embeddingDimensions = 384;
const sampleModel = 'sample:hashed-terms:1';
const ignoredTerms = new Set('about after and are can could does for from has how into our please that the their this was what when where which who will with would you your'.split(' '));

export function knowledgeTerms(text: string) {
  return (text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]{3,40}/gu) || [])
    .filter(term => !ignoredTerms.has(term));
}

function sampleEmbedding(text: string) {
  const vector: number[] = Array(embeddingDimensions).fill(0);
  for (const term of new Set(knowledgeTerms(text))) {
    const feature = term.replace(/(?:ing|es|s)$/, '');
    const digest = createHash('sha256').update(feature).digest();
    vector[digest.readUInt16BE(0) % embeddingDimensions] += digest[2] % 2 ? 1 : -1;
  }
  if (!vector.some(value => value !== 0)) vector[0] = 1;
  return vector;
}

function embeddingKey() {
  const {EMBEDDING_API_KEY,EMBEDDING_API_URL,AI_API_URL,AI_API_KEY}=process.env;
  return EMBEDDING_API_KEY||
    (EMBEDDING_API_URL===geminiEmbeddingEndpoint&&AI_API_URL===geminiChatEndpoint?AI_API_KEY:undefined);
}

export function embeddingModel() {
  if (!process.env.EMBEDDING_PROVIDER || process.env.EMBEDDING_PROVIDER === 'sample') return sampleModel;
  const { EMBEDDING_PROVIDER, EMBEDDING_MODEL, EMBEDDING_VERSION, EMBEDDING_API_URL } = process.env;
  if (EMBEDDING_PROVIDER !== 'live' || !EMBEDDING_MODEL || !EMBEDDING_API_URL || !embeddingKey()) {
    throw new Error('The embedding provider is disconnected. Check its configuration or use sample mode.');
  }
  return `live:${EMBEDDING_MODEL}:${EMBEDDING_VERSION || '1'}`;
}

const embeddingResponse = z.object({ usage:z.unknown().optional(),data: z.array(z.object({
  index: z.number().int().nonnegative().optional(),
  embedding: z.array(z.number().finite()).length(embeddingDimensions).refine(values => values.some(value => value !== 0)),
})) });

export async function embedKnowledge(texts: string[], model = embeddingModel(), signal?: AbortSignal) {
  if (model === sampleModel) return texts.map(sampleEmbedding);
  const { EMBEDDING_API_URL, EMBEDDING_MODEL } = process.env;
  try {
    const response = await requestProviderJson({
      url:EMBEDDING_API_URL!,key:embeddingKey()!,model:EMBEDDING_MODEL!,signal,timeoutMs:12000,
      body:{model:EMBEDDING_MODEL,input:texts,dimensions:embeddingDimensions},maxBytes:1024*1024,operation:'embedding',
    });
    const { data,usage } = embeddingResponse.parse(response);
    noteProviderUsage(usage,texts.join('\n'),'');
    // Gemini's JSON encoding omits the zero-valued index on the first item.
    const ordered=data.map((item,position)=>({
      embedding:item.embedding,index:item.index??(EMBEDDING_API_URL===geminiEmbeddingEndpoint&&position===0?0:-1),
    })).sort((a,b)=>a.index-b.index);
    if (ordered.length !== texts.length || ordered.some((item,index)=>item.index!==index)) throw new Error('Unexpected embedding indices');
    return ordered.map(item=>item.embedding);
  } catch(error) {
    if(error instanceof ProviderRequestError||signal?.aborted) throw error;
    throw invalidProviderResponse('The embedding provider returned invalid vectors. Check the provider before retrying.');
  }
}

export function meteredEmbeddings(ctx:UsageContext,texts:string[],model:string,signal?:AbortSignal) {
  return trackAi(ctx,'embedding',()=>embedKnowledge(texts,model,signal),{mode:model===sampleModel?'sample':'live',model});
}

export async function knowledgeQuery(question: string, signal?: AbortSignal,ctx?:UsageContext) {
  if(portfolioGemini&&!portfolioKnowledgeQuestion(question)) throw new ApiError(422,'PORTFOLIO_FIXTURES_ONLY','Choose a prepared knowledge question.');
  const keywords = [...new Set(knowledgeTerms(question))].slice(0, 20).join(' | ');
  if (!keywords) return { keywords, model: null, vector: null };
  try {
    const model = embeddingModel();
    const [vector] = await (ctx?meteredEmbeddings(ctx,[question],model,signal):embedKnowledge([question],model,signal));
    return { keywords, model, vector: JSON.stringify(vector) };
  } catch(error) {
    const reason=error instanceof ProviderRequestError&&error.code==='PROVIDER_RATE_LIMIT'?'The embedding provider rate limit was reached.'
      :error instanceof ApiError&&error.status===429?error.message:'Semantic search is temporarily unavailable.';
    return { keywords, model: null, vector: null, warning:reason+' Showing keyword matches.' };
  }
}

export async function retrieveKnowledge(db: PoolClient, workspaceId: string, actor: string,
  query: Awaited<ReturnType<typeof knowledgeQuery>>, workspaceOnly = false) {
  if (!query.keywords) return Promise.resolve([]);
  const passages=await rows<KnowledgePassage>(db, `
    with input as (select to_tsquery('english',$2) terms, $3::vector vector),
    ranked as (
      select d.id "documentId",d.name,c.part,c.page,c.content_hash revision,c.text,
        ts_rank(c.terms,input.terms) lexical,
        case when c.embedding_model=$4 and input.vector is not null then 1-(c.embedding <=> input.vector) else 0 end semantic
      from document_chunks c
      join documents d on (d.workspace_id,d.id)=(c.workspace_id,c.document_id)
      join memberships m on m.workspace_id=d.workspace_id and m.user_id=$5
      cross join input
      where d.workspace_id=$1 and d.state='Indexed' and (d.visibility='workspace' or (not $6::boolean and m.role in ('owner','manager')))
        and ($7::uuid is null or d.id=$7 and c.embedding_model=$8)
    )
    select "documentId",name,part,page,revision,text from ranked
    where lexical>0 or semantic>=0.28
    order by lexical+greatest(semantic,0) desc,"documentId",part limit 5
  `, [workspaceId, query.keywords, query.vector, query.model, actor, workspaceOnly,portfolioGemini?portfolioDocumentId(workspaceId):null,
    portfolioGemini?embeddingModel():null]);
  return portfolioGemini?portfolioPassages(workspaceId,passages):passages;
}

export function knowledgeSourceId(source: KnowledgePassage) {
  return source.documentId + ':' + source.part;
}

const insufficientEvidence = 'The available documents contain insufficient evidence to answer this question.';
const prices = /(?:[$€£]\s*\d[\d,.]*|\b(?:USD|EUR|GBP|PKR)\s+\d[\d,.]*)/gi;

export function groundedAnswer(question: string, sources: KnowledgePassage[],
  selections: {id: string; quote: string}[] | undefined, provider: string): KnowledgeAnswer {
  const terms = new Set(knowledgeTerms(question));
  const asksPrice = /\b(?:pric(?:e|es|ing)|costs?|rates?|fees?|charges?|how much)\b/i.test(question);
  const evidence = sources.flatMap(source => {
    const candidates = source.text.split(/(?<=[.!?])\s+|\n+/).map(text => text.trim()).filter(Boolean);
    const relevant = candidates.map(quote => ({
      quote, matches: new Set(knowledgeTerms(quote).filter(term => terms.has(term))).size,
    })).filter(item => item.matches && (!asksPrice || item.quote.match(prices))).sort((a,b) => b.matches - a.matches);
    return relevant.length ? [{ source, ...relevant[0] }] : [];
  });
  if (asksPrice && evidence.length > 1) {
    const best = Math.max(...evidence.map(item => item.matches));
    const competing = evidence.filter(item => item.matches === best);
    if (new Set(competing.flatMap(item => item.quote.match(prices) || []).map(price => price.replace(/[\s,.]+$/, ''))).size > 1) {
      return { answer: 'The documents give different pricing. Review the cited passages before using a price.',
        citations: competing.map(item => item.source), provider, sufficient: false };
    }
  }
  const quotes = selections === undefined ? evidence.slice(0, 2) : selections.flatMap(item => {
    const source = sources.find(source => knowledgeSourceId(source) === item.id);
    const quote = item.quote.trim();
    return source && quote && source.text.includes(quote) ? [{ source, quote }] : [];
  });
  return {
    answer: quotes.length ? [...new Set(quotes.map(item => '“' + item.quote + '”'))].join(' ') : insufficientEvidence,
    citations: [...new Map(quotes.map(item => [knowledgeSourceId(item.source), item.source])).values()],
    provider, sufficient: quotes.length > 0,
  };
}
