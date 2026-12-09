import { afterEach,expect,it,vi } from 'vitest';
import { embeddingDimensions,embedKnowledge,groundedAnswer } from '../apps/api/src/knowledge';
import { documentPassages,extractDocument } from '../apps/worker/src/document-text';
import { pricingPdf } from './knowledge-fixture';

afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});

it('extracts page text from a real two-page PDF without mixing page references',async()=>{
  const text=await extractDocument(new Uint8Array(pricingPdf(['Agency introduction.','Atlas costs USD 2,400.'])),'application/pdf');
  expect(documentPassages(text)).toEqual([
    expect.objectContaining({page:1,text:'Agency introduction.'}),
    expect.objectContaining({page:2,text:'Atlas costs USD 2,400.'}),
  ]);
});

it('splits on natural boundaries and keeps overlapping evidence with stable hashes',()=>{
  const text=Array.from({length:100},(_,index)=>'Detailed scope and acceptance requirement number '+index+'.').join(' ');
  const parts=documentPassages([{page:3,text}]);
  expect(parts.length).toBeGreaterThan(1);
  expect(parts[1].text).toContain(parts[0].text.slice(-100));
  expect(parts.every(item=>item.page===3&&item.text.length<=1800)).toBe(true);
  expect(documentPassages([{page:3,text}])).toEqual(parts);
});

it('requires source-backed quotes and abstains on insufficient evidence',()=>{
  const source={documentId:'catalogue',name:'Price list',part:2,page:2,revision:null,text:'Atlas redesign costs USD 2,400.'};
  const question='What is the Atlas redesign price?';
  const invented=groundedAnswer(question,[source],[{id:'catalogue:2',quote:'Atlas costs USD 100.'}],'fixture');
  expect(invented).toMatchObject({sufficient:false,citations:[]});
  expect(groundedAnswer(question,[source],[{id:'catalogue:2',quote:source.text}],'fixture')).toMatchObject({sufficient:true,citations:[source]});
  expect(groundedAnswer(question,[{...source,text:'Atlas redesign is available.'}],undefined,'sample').sufficient).toBe(false);
});

it('validates an OpenAI-compatible fixture response, dimensions, and input order',async()=>{
  vi.stubEnv('EMBEDDING_PROVIDER','live');
  vi.stubEnv('EMBEDDING_API_URL','https://embeddings.example.test/v1/embeddings');
  vi.stubEnv('EMBEDDING_API_KEY','fixture-key');
  vi.stubEnv('EMBEDDING_MODEL','fixture-model');
  const vector=(first:number)=>[first,...Array(embeddingDimensions-1).fill(0)];
  const fetcher=vi.fn(async()=>Response.json({data:[{index:1,embedding:vector(2)},{index:0,embedding:vector(1)}]}));
  vi.stubGlobal('fetch',fetcher);
  expect(await embedKnowledge(['first passage','second passage'])).toEqual([vector(1),vector(2)]);
  expect(fetcher).toHaveBeenCalledWith(expect.stringMatching(/\/embeddings$/),expect.objectContaining({
    body:JSON.stringify({model:'fixture-model',input:['first passage','second passage'],dimensions:384}),
  }));
  fetcher.mockResolvedValueOnce(Response.json({data:[{index:0,embedding:[1,2]}]}));
  await expect(embedKnowledge(['first passage'])).rejects.toThrow('invalid vectors');
});
