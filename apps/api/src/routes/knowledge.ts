import { createHash } from 'node:crypto';
import { raw, type Router } from 'express';
import { z } from 'zod';
import { documentLimit, documentVisibility, line, type KnowledgeDocument } from '@leadforge/shared';
import { first, rows } from '../db';
import { ApiError,audit,conflict,invalid,required } from '../domain';
import { param, staff, type Scoped } from '../http';
import { knowledgeQuery, retrieveKnowledge } from '../knowledge';
import { portfolioGemini } from '../demo';
import { requirePortfolioQuestion } from '../portfolio-ai';
import { publicDemo,serverlessDemo } from '../demo';
import { documentStorageKey,knowledgeBucket,loadDocument } from '../storage';

const visibility = z.enum(documentVisibility);
const fileTypes: Record<string, string> = { pdf:'application/pdf', txt:'text/plain', md:'text/markdown', markdown:'text/markdown' };

function documentType(name:string) {
  const extension=name.split('.').pop()!.toLowerCase();
  const mediaType=name.includes('.')&&Object.hasOwn(fileTypes,extension)?fileTypes[extension]:undefined;
  if(!mediaType||/[\\/\u0000-\u001f]/.test(name)) invalid('Choose a PDF, TXT, or Markdown file.');
  return mediaType;
}

function documentHash(bytes:Buffer,mediaType:string) {
  if(!bytes.length||bytes.length>documentLimit) invalid('Select a nonempty document up to 8 MB.');
  if(mediaType==='application/pdf'&&!bytes.subarray(0,1024).includes(Buffer.from('%PDF-'))) invalid('The file has no PDF header.');
  return createHash('sha256').update(bytes).digest('hex');
}

async function reserveCapacity(db:Parameters<typeof first>[0],w:string) {
  const capacity=required(await first<{count:number;pending:number}>(db,`select count(*)::int count,
    count(*) filter(where state in ('Uploading','Queued','Processing'))::int pending from documents where workspace_id=$1`,[w]));
  if(capacity.count>=(publicDemo?12:250)||capacity.pending>=(publicDemo?3:20)) throw new ApiError(429,'DOCUMENT_QUOTA',
    'The workspace document capacity is full. Remove old documents or wait for indexing to finish.');
}

export function knowledgeRoutes(router: Router, scope: Scoped) {
  router.get('/documents', scope(({db,w}) => rows<KnowledgeDocument>(db,`select id,name,state,error,created_at,visibility,stored,page_count
    from documents where workspace_id=$1 order by created_at desc,id limit 100`,[w])));
  router.post('/documents', scope(async({db,w,role,actor,req}) => {
    staff(role);
    if(portfolioGemini) throw new ApiError(403,'PORTFOLIO_FIXTURES_ONLY','Only the prepared fictional guide can be indexed in the public Gemini demo.');
    if(serverlessDemo&&req.is('application/octet-stream')) throw new ApiError(413,'DIRECT_UPLOAD_REQUIRED','Upload the original through private file storage.');
    if(req.is('application/octet-stream')) await new Promise<void>((resolve,reject)=>
      raw({type:'application/octet-stream',limit:documentLimit,inflate:false})(req,req.res!,error=>error?reject(error):resolve()));
    let name: string;
    let bytes: Buffer;
    let access: z.infer<typeof visibility>;
    if (Buffer.isBuffer(req.body)) {
      try { name=decodeURIComponent(req.get('X-Document-Name') || ''); }
      catch { return invalid('The document filename is invalid.'); }
      access=visibility.default('workspace').parse(req.get('X-Document-Visibility'));
      bytes=req.body;
    } else {
      const input=z.object({name:line,body:z.string().min(1).max(100000),visibility:visibility.default('workspace')}).parse(req.body);
      ({name,visibility:access}=input);
      bytes=Buffer.from(input.body);
    }
    name=line.parse(name);
    const mediaType=documentType(name);
    const hash=documentHash(bytes,mediaType);
    await db.query('select pg_advisory_xact_lock(hashtextextended($1,73))',[w]);
    const existing=await first<{id:string}>(db,`select id from documents where workspace_id=$1 and visibility=$2 and content_hash=$3
      and state not in ('Deleting','Delete failed')`,[w,access,hash]);
    if(existing) return {...existing,duplicate:true};
    await reserveCapacity(db,w);
    const item=await first<{id:string}>(db,`insert into documents(workspace_id,uploader_id,name,upload_bytes,content_hash,media_type,visibility)
      values($1,$2,$3,$4,$5,$6,$7) on conflict do nothing returning id`,[w,actor,name,bytes,hash,mediaType,access]);
    if (item) {
      await audit(db,w,actor,'Document uploaded',item.id,{name,visibility:access});
      return {...item,duplicate:false};
    }
    const duplicate=required(await first<{id:string}>(db,`select id from documents where workspace_id=$1 and visibility=$2 and content_hash=$3
      and state not in ('Deleting','Delete failed')`,[w,access,hash]));
    return {...duplicate,duplicate:true};
  },202));
  if(serverlessDemo&&!portfolioGemini){
    router.post('/document-uploads',scope(async({db,w,actor,role,req})=>{
      staff(role);
      const input=z.strictObject({name:line,bytes:z.number().int().min(1).max(documentLimit),visibility}).parse(req.body);
      const mediaType=documentType(input.name);
      await db.query('select pg_advisory_xact_lock(hashtextextended($1,73))',[w]);
      await reserveCapacity(db,w);
      const document=required(await first<{id:string}>(db,`insert into documents(workspace_id,uploader_id,name,media_type,visibility,state,upload_expires_at,expected_upload_bytes)
        values($1,$2,$3,$4,$5,'Uploading',now()+interval '30 minutes',$6) returning id`,[w,actor,input.name,mediaType,input.visibility,input.bytes]));
      return {id:document.id,bucket:knowledgeBucket,path:documentStorageKey(w,document.id),mediaType};
    },201));
    router.post('/document-uploads/:id/complete',scope(async({db,w,actor,role,req})=>{
      staff(role);
      const id=param(req);
      await db.query('select pg_advisory_xact_lock(hashtextextended($1,73))',[w]);
      const entry=required(await first<{state:string;name:string;visibility:string;expires:Date|null;size:number|null}>(db,`select state,name,visibility,
        upload_expires_at expires,expected_upload_bytes size from documents where workspace_id=$1 and id=$2 and uploader_id=$3 for update`,[w,id,actor]));
      if(['Queued','Processing','Indexed'].includes(entry.state)) return {id,duplicate:false};
      if(entry.state!=='Uploading'||!entry.expires||entry.expires.getTime()<=Date.now()) conflict('This upload expired or is unavailable. Start a new upload.');
      let bytes:Buffer;
      try {bytes=Buffer.from(await loadDocument(w,id));}
      catch {return conflict('The uploaded original is unavailable. Upload the file and try again.');}
      if(bytes.length!==entry.size) invalid('The uploaded file size did not match the selected file.');
      const hash=documentHash(bytes,documentType(entry.name));
      const match=await first<{id:string}>(db,`select id from documents where workspace_id=$1 and visibility=$2 and content_hash=$3
        and state not in ('Deleting','Delete failed')`,[w,entry.visibility,hash]);
      if(match){
        await db.query("update documents set state='Deleting' where workspace_id=$1 and id=$2",[w,id]);
        return {...match,duplicate:true};
      }
      await db.query(`update documents set state='Queued',stored=true,content_hash=$3,upload_expires_at=null,expected_upload_bytes=null
        where workspace_id=$1 and id=$2`,[w,id,hash]);
      await audit(db,w,actor,'Document uploaded',id,{name:entry.name,visibility:entry.visibility});
      return {id,duplicate:false};
    },202));
  }
  router.delete('/documents/:id', scope(async({db,w,role,actor,req}) => {
    staff(role);
    const id=param(req);
    const document=required(await first<{state:string}>(db,'select state from documents where workspace_id=$1 and id=$2 for update',[w,id]));
    if (document.state!=='Deleting') {
      await db.query("update documents set state='Deleting',error=null,claim_id=null,lease_until=null where workspace_id=$1 and id=$2",[w,id]);
      await audit(db,w,actor,'Document removal requested',id);
    }
    return {id};
  },202));
  router.patch('/documents/:id', scope(async({db,w,role,actor,req}) => {
    staff(role);
    const {visibility:access}=z.object({visibility}).parse(req.body);
    const item=required(await first<{id:string}>(db,`update documents set visibility=$3 where workspace_id=$1 and id=$2
      and state not in ('Deleting','Delete failed') returning id`,[w,param(req),access]));
    await audit(db,w,actor,'Document access revised',item.id,{visibility:access});
    return item;
  }));
  router.post('/documents/:id/retry', scope(async({db,w,role,actor,req}) => {
    staff(role);
    const id=param(req);
    const item=required(await first<{state:string}>(db,'select state from documents where workspace_id=$1 and id=$2 for update',[w,id]));
    if (!['Failed','Indexed'].includes(item.state)) conflict('Reindexing is available for indexed or failed documents.');
    await db.query("update documents set state='Queued',error=null,uploader_id=$3 where workspace_id=$1 and id=$2",[w,id,actor]);
    await audit(db,w,actor,'Document reindex requested',id);
    return {id};
  },202));
  router.get('/documents/:id/chunks/:part', scope(async({db,w,req}) => {
    const part=z.coerce.number().int().min(1).max(500).parse(req.params.part);
    const revision=z.string().regex(/^[a-f0-9]{64}$/).optional().parse(req.query.revision);
    return required(await first(db,`select d.id "documentId",d.name,c.part,c.page,c.content_hash revision,c.text,
      exists(select 1 from document_chunks n where n.workspace_id=c.workspace_id and n.document_id=c.document_id and n.part=c.part+1) "hasNext"
      from document_chunks c join documents d on (d.workspace_id,d.id)=(c.workspace_id,c.document_id)
      where d.workspace_id=$1 and d.id=$2 and c.part=$3 and d.state='Indexed' and ($4::text is null or c.content_hash=$4)`,
      [w,param(req),part,revision??null]),'This passage has changed or is unavailable.');
  }));
  router.get('/knowledge/search', scope(async({db,w,actor,req}) => {
    const question=z.string().trim().min(2).max(400).parse(req.query.q);
    if(portfolioGemini) requirePortfolioQuestion(question);
    const parameters=await knowledgeQuery(question,undefined,{w,actor});
    const passages=await retrieveKnowledge(db,w,actor,parameters);
    return req.query.details==='1'?{passages,warning:parameters.warning}:passages;
  }));
}
