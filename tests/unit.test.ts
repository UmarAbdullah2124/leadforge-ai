import { afterEach,describe,expect,it,vi } from 'vitest';
import { calculateScore,priority } from '@leadforge/shared';
import { optOutQuote } from '../apps/api/src/domain';
import { embedKnowledge } from '../apps/api/src/knowledge';
import { geminiChatEndpoint,geminiEmbeddingEndpoint } from '../apps/api/src/provider-json';
import { extractReply } from '../apps/worker/src/providers';
vi.mock('../apps/api/src/provider-coordination',()=>({
  acquireGeminiPermit:async()=>({kind:'allowed',permit:{}}),
  releaseGeminiPermit:async()=>undefined,
}));
describe('scoring policy',()=>{
  it('rounds Horizon once and preserves weighted points',()=>{
    const score=calculateScore([85,95,80,60,90],[true,true,true,true,true]);
    expect(score.breakdown.map(factor=>factor.points)).toEqual([21.25,23.75,16,9,13.5]);
    expect(score).toMatchObject({total:83.5,display:84,coverage:5});
    expect(priority(score.display)).toBe('High');
  });
  it('uses neutral inputs for values without evidence',()=>{
    const score=calculateScore([80,85,85,10,75],[true,true,true,null,true]);
    expect(score).toMatchObject({total:77,display:77,coverage:4});
    expect(score.breakdown[3]).toMatchObject({evidenced:false,value:50,points:7.5});
  });
});

describe('reply opt-out evidence',()=>{
  it.each([
    ['Thanks for the proposal. Please stop contacting me.', 'Please stop contacting me.'],
    ['Remove me from your mailing list.\r\nRegards, Casey', 'Remove me from your mailing list.'],
    ['Could you please take my email address off your distribution list?', 'Could you please take my email address off your distribution list?'],
    ['Please don’t send me any more emails.', 'Please don’t send me any more emails.'],
    ['Unsubscribe.', 'Unsubscribe.'],
  ])('quotes the customer request in %j',(body,quote)=>{
    expect(optOutQuote(body)).toBe(quote);
  });

  it.each([
    'Could you send me the proposal?',
    'Please don’t stop contacting me.',
    'Unsubscribe from product updates in your account settings.',
    '> Please stop contacting me.\nI would still like the quote.',
    'I would still like the quote.\nOn Tuesday Casey wrote:\nPlease stop contacting me.',
  ])('leaves %j without an opt-out recommendation',body=>{
    expect(optOutQuote(body)).toBeNull();
  });
});

describe('reply evidence',()=>{
  afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});

  it('keeps the original wording and leaves unspecified or ambiguous details unknown',async()=>{
    vi.stubEnv('AI_PROVIDER','sample');
    expect(await extractReply('We need a storefront redesign. Our budget is $4,000. Can you finish within six weeks?')).toEqual({
      requirements:'We need a storefront redesign.',budget:{amount:4000,currency:null,quote:'Our budget is $4,000.'},
      timeline:'within six weeks',objections:null,provider:'AI sample output',
    });
    expect((await extractReply('Our budget is USD 4,000 to USD 6,000.')).budget).toBeNull();
    expect((await extractReply('Our budget is -$4,000.')).budget).toBeNull();
    expect((await extractReply('Our budget increased by 10%.')).budget).toBeNull();
  });

  it('ignores invented live-provider quotes and derives the budget from the verified text',async()=>{
    vi.stubEnv('AI_PROVIDER','live');
    vi.stubEnv('AI_API_URL','https://provider.example.test');
    vi.stubEnv('AI_API_KEY','test-key');
    vi.stubEnv('AI_MODEL','test-model');
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json({choices:[{message:{content:JSON.stringify({
      requirements:'We need a mobile app.',budget:'Budget is EUR 4,150.50',timeline:null,objections:'we are worried about delays',
    })}}]})));
    expect(await extractReply('Budget is EUR 4,150.50, but we are worried about delays.')).toEqual({
      requirements:null,budget:{amount:4150.50,currency:'EUR',quote:'Budget is EUR 4,150.50'},
      timeline:null,objections:'we are worried about delays',provider:'Live AI · test-model',
    });
  });

  it('asks Gemini for the reply evidence schema before checking the quotes',async()=>{
    vi.stubEnv('AI_PROVIDER','live');
    vi.stubEnv('AI_API_URL','https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    vi.stubEnv('AI_API_KEY','test-key');
    vi.stubEnv('AI_MODEL','gemini-fixture');
    const content=JSON.stringify({requirements:null,budget:'Our budget is USD 4,000.',timeline:null,objections:null});
    const mock=vi.fn(async(_input:RequestInfo|URL,_options:RequestInit)=>Response.json({choices:[{message:{content}}]}));
    vi.stubGlobal('fetch',mock);
    expect((await extractReply('Our budget is USD 4,000.')).budget).toMatchObject({amount:4000,currency:'USD'});
    const request=JSON.parse(String(mock.mock.calls[0][1].body));
    expect(request.response_format).toMatchObject({
      type:'json_schema',json_schema:{schema:{required:['requirements','budget','timeline','objections']}},
    });
  });

  it.each([
    ['Our budget is CHF 5,100 before May 8.','May 8','before May 8'],
    ['Our budget is USD 12,000 before 2027-02-10.','2027-02-10','before 2027-02-10'],
    ['We can start no earlier than Friday.','Friday','no earlier than Friday'],
    ['We can deliver on or before December 8, 2027.','before December 8','on or before December 8, 2027'],
    ['We can deliver not before December 8.','before December 8','not before December 8'],
    ['Finish within six business weeks.','six business weeks','within six business weeks'],
    ['Plan delivery between May 8 and May 12.','May 12','between May 8 and May 12'],
    ['Plan delivery after May 8 and before May 12.','before May 12','after May 8 and before May 12'],
    ['Start before May 8. Alternatively, start after May 8.','May 8',null],
    ['Can we finish before May 8?','before May 9',null],
    ['We have no deadline.\n> Please finish before May 8.','May 8',null],
    ['Please finish May 8.','May 8','May 8'],
  ])('grounds the Gemini timeline for %j without losing its meaning',async(body,quote,expected)=>{
    vi.stubEnv('AI_PROVIDER','live');
    vi.stubEnv('AI_API_URL',geminiChatEndpoint);
    vi.stubEnv('AI_API_KEY','test-key');
    vi.stubEnv('AI_MODEL','gemini-fixture');
    const content=JSON.stringify({requirements:null,budget:null,timeline:quote,objections:null});
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json({choices:[{message:{content}}]})));
    expect((await extractReply(body)).timeline).toBe(expected);
  });
});

describe('Gemini embeddings',()=>{
  afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});

  it('accepts an omitted zero index and preserves the order of validated 384-dimensional vectors',async()=>{
    vi.stubEnv('AI_API_URL',geminiChatEndpoint);
    vi.stubEnv('AI_API_KEY','fixture-key');
    vi.stubEnv('EMBEDDING_API_KEY','');
    vi.stubEnv('EMBEDDING_API_URL',geminiEmbeddingEndpoint);
    vi.stubEnv('EMBEDDING_MODEL','gemini-embedding-001');
    const first=Array(384).fill(.5);
    const second=Array(384).fill(.25);
    const mock=vi.fn(async(_input:RequestInfo|URL,_options:RequestInit)=>Response.json({data:[{embedding:first},{index:1,embedding:second}]}));
    vi.stubGlobal('fetch',mock);
    await expect(embedKnowledge(['first','second'],'live:gemini-embedding-001:1')).resolves.toEqual([first,second]);
    expect(JSON.parse(String(mock.mock.calls[0][1].body)).dimensions).toBe(384);
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json({data:[{embedding:first},{embedding:second}]})));
    await expect(embedKnowledge(['first','second'],'live:gemini-embedding-001:1')).rejects.toThrow('invalid vectors');
  });
});
