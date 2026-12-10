import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { first, rows, transaction } from '../../api/src/db';
import { ApiError,audit } from '../../api/src/domain';
import { meteredEmbeddings,embeddingModel } from '../../api/src/knowledge';
import { portfolioGemini } from '../../api/src/demo';
import { portfolioDocumentBytes,portfolioDocumentId } from '../../api/src/portfolio-ai';
import { ProviderRequestError } from '../../api/src/provider-json';
import { loadDocument, removeDocument, storeDocument } from '../../api/src/storage';
import { errorCode,logEvent } from '../../api/src/telemetry';
import { documentPassages, extractDocument } from './document-text';
import { workingWorkspace } from '../../api/src/services/lifecycle';

interface Claim { id:string; workspace_id:string; claim_id:string; uploader_id:string }
interface Original { stored:boolean; media_type:string; body:string|null; upload_bytes:Buffer|null }
function currentClaim(db: PoolClient, item: Claim) {
  return first<Original>(db,`select stored,media_type,body,upload_bytes from documents
    where workspace_id=$1 and id=$2 and claim_id=$3 and state='Processing' for update`,[item.workspace_id,item.id,item.claim_id]);
}

async function checkUploader(db: PoolClient, item: Claim) {
  if (!await first(db,"select 1 from memberships where workspace_id=$1 and user_id=$2 and role in ('owner','manager')",
    [item.workspace_id,item.uploader_id])) throw new Error('The uploader no longer has permission to index this document.');
}

function failureMessage(error: unknown, fallback: string) {
  return error instanceof Error && /^(?:The |Private document storage)/.test(error.message) ? error.message : fallback;
}

export async function indexClaim(item: Claim) {
  const {id,workspace_id:w,claim_id:claim}=item;
  let phase='load';
  try {
    const original=await transaction(async db=>{
      if(!await workingWorkspace(db,w)) return;
      const file=await currentClaim(db,item);
      if (!file) return;
      await checkUploader(db,item);
      if (!file.stored) {
        const bytes=file.upload_bytes ?? Buffer.from(file.body ?? '');
        if (!bytes.length) throw new Error('The file has no readable text.');
        await storeDocument(w,id,file.media_type,bytes);
        await db.query('update documents set stored=true,upload_bytes=null,body=null where workspace_id=$1 and id=$2',[w,id]);
        return {mediaType:file.media_type,bytes:new Uint8Array(bytes)};
      }
      return {mediaType:file.media_type};
    });
    if (!original) return;
    const bytes=original.bytes ?? await loadDocument(w,id);
    if(portfolioGemini&&(id!==portfolioDocumentId(w)||original.mediaType!=='text/markdown'||
        !Buffer.from(bytes).equals(await portfolioDocumentBytes())))
      throw new Error('The public Gemini demo indexes only the prepared fictional guide.');
    phase='extract';
    const pages=await extractDocument(bytes,original.mediaType);
    const passages=documentPassages(pages);
    phase='embed';
    const model=embeddingModel();
    const unique=new Map(passages.map(part=>[part.hash,part.text]));
    const cached=await transaction(db=>rows<{content_hash:string;embedding:string}>(db,`select distinct on (content_hash) content_hash,embedding::text
      from document_chunks where workspace_id=$1 and document_id=$2 and embedding_model=$3
      and content_hash=any($4::text[])`,[w,id,model,[...unique.keys()]]));
    const vectors=new Map(cached.map(part=>[part.content_hash,part.embedding]));
    const missing=[...unique].filter(([hash])=>!vectors.has(hash));
    for (let index=0;index<missing.length;index+=16) {
      const batch=missing.slice(index,index+16);
      const embeddings=await transaction(async db=>{
        if(!await workingWorkspace(db,w)) return;
        await checkUploader(db,item);
        return meteredEmbeddings({w,reference:id},batch.map(([,text])=>text),model);
      });
      if(!embeddings) return;
      for (const [offset,[hash]] of batch.entries()) vectors.set(hash,JSON.stringify(embeddings[offset]));
    }
    phase='store';
    await transaction(async db=>{
      if(!await workingWorkspace(db,w)) return;
      if (!await currentClaim(db,item)) return;
      await checkUploader(db,item);
      await db.query('delete from document_chunks where workspace_id=$1 and document_id=$2',[w,id]);
      await db.query(`insert into document_chunks(workspace_id,document_id,part,text,page,content_hash,embedding,embedding_model)
        select $1,$2,ord::integer,part.text,part.page,part.hash,part.embedding::vector,$4
        from unnest($3::text[], $5::int[], $6::text[], $7::text[]) with ordinality part(text,page,hash,embedding,ord)`,
        [w,id,passages.map(part=>part.text),model,passages.map(part=>part.page),
          passages.map(part=>part.hash),passages.map(part=>vectors.get(part.hash))]);
      await db.query(`update documents set state='Indexed',error=null,claim_id=null,lease_until=null,page_count=$3
        where workspace_id=$1 and id=$2`,[w,id,original.mediaType==='application/pdf'?pages.length:null]);
      await audit(db,w,item.uploader_id,'Document indexed',id,{chunks:passages.length,model});
    });
  } catch(error) {
    logEvent('document_index_error',{phase,code:errorCode(error),
      reference_error:error instanceof ReferenceError,type_error:error instanceof TypeError});
    await transaction(db=>db.query(`update documents set state='Failed',error=$4,claim_id=null,lease_until=null
      where workspace_id=$1 and id=$2 and claim_id=$3 and state='Processing'`,
      [w,id,claim,error instanceof ProviderRequestError||error instanceof ApiError&&error.status===429?error.message:
        failureMessage(error,'Indexing failed. Retry the document.')]));
  }
}

export async function processDocuments() {
  const removed=await transaction(async db=>{
    const pending=await first<{workspace_id:string;id:string;stored:boolean;content_hash:string|null;direct_upload:boolean}>(db,
      `select workspace_id,id,stored,content_hash,upload_expires_at is not null direct_upload from documents
        where (state='Deleting' or (state='Uploading' and upload_expires_at<=now()))
        and exists(select 1 from workspaces w where w.id=documents.workspace_id and w.deleting_at is null
          and (w.public_demo_expires_at is null or w.public_demo_expires_at>now()))
        order by created_at limit 1 for update skip locked`);
    if (!pending) return false;
    const {workspace_id:w,id}=pending;
    if(!await workingWorkspace(db,w,true)) return false;
    try {
      if (pending.stored || pending.content_hash || pending.direct_upload) await removeDocument(w,id);
    } catch(error) {
      await db.query("update documents set state='Delete failed',error=$3 where workspace_id=$1 and id=$2",
        [w,id,failureMessage(error,'Removal failed. Retry removal.')]);
      return true;
    }
    await db.query('delete from documents where workspace_id=$1 and id=$2',[w,id]);
    return true;
  });
  const item=await transaction(db=>first<Claim>(db,`
    with candidate as (
      select workspace_id,id from documents
      where (state='Queued' or (state='Processing' and lease_until<=now()))
        and exists(select 1 from workspaces w where w.id=documents.workspace_id and w.deleting_at is null
          and (w.public_demo_expires_at is null or w.public_demo_expires_at>now()))
      order by created_at limit 1 for update skip locked
    )
    update documents d set state='Processing',claim_id=$1,lease_until=now()+interval '5 minutes',error=null
    from candidate c where (d.workspace_id,d.id)=(c.workspace_id,c.id)
    returning d.id,d.workspace_id,d.claim_id,d.uploader_id`,[randomUUID()]));
  if (item) await indexClaim(item);
  return removed||Boolean(item);
}
