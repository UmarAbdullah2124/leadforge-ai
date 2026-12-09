import { documentLimit } from '@leadforge/shared';
import { localDemo, localToken } from './auth';

export const knowledgeBucket = 'leadforge-knowledge';

function storageConfig() {
  const local = new URL(process.env.SUPABASE_STORAGE_URL || 'http://127.0.0.1:55434');
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(local.hostname);
  const origin = process.env.SUPABASE_URL?.replace(/\/$/, '');
  const url = process.env.SUPABASE_STORAGE_URL || (localDemo ? local.href : origin && origin + '/storage/v1');
  const key = process.env.SUPABASE_STORAGE_SERVICE_KEY || (localDemo && loopback ? localToken('service_role') : '');
  if (!url || !key) throw new Error('Private document storage is disconnected. Check the server configuration.');
  return { url: url.replace(/\/$/, ''), key };
}

export function documentStorageKey(workspaceId: string, documentId: string) {
  return encodeURIComponent(workspaceId) + '/' + encodeURIComponent(documentId);
}

async function storage(path: string, options: RequestInit = {}) {
  const { url, key } = storageConfig();
  const headers = new Headers(options.headers);
  headers.set('apikey', key);
  if (!key.startsWith('sb_secret_')) headers.set('Authorization', 'Bearer ' + key);
  try {
    return await fetch(url + path, { ...options, headers, redirect: 'error', signal: AbortSignal.timeout(15000) });
  } catch {
    throw new Error('Private document storage is unavailable. Retry when the service is healthy.');
  }
}

let bucketReady: Promise<void> | undefined;
function ensureBucket() {
  bucketReady ??= (async () => {
    let response = await storage('/bucket/' + knowledgeBucket);
    if (response.status === 404 || response.status === 400) {
      const created = await storage('/bucket', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: knowledgeBucket, name: knowledgeBucket, public: false, file_size_limit: documentLimit }),
      });
      if (!created.ok) await created.body?.cancel();
      response = await storage('/bucket/' + knowledgeBucket);
    }
    if (!response.ok || (await response.json()).public !== false) {
      throw new Error('The knowledge bucket must exist and be private.');
    }
  })().catch(error => { bucketReady = undefined; throw error; });
  return bucketReady;
}

export async function storeDocument(workspaceId: string, documentId: string, mediaType: string, bytes: Buffer) {
  await ensureBucket();
  const response = await storage('/object/' + knowledgeBucket + '/' + documentStorageKey(workspaceId, documentId), {
    method: 'POST', headers: { 'Content-Type': mediaType, 'x-upsert': 'true', 'Cache-Control': 'no-store' },
    body: new Uint8Array(bytes),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error('The original could not be written to private storage.');
}

export async function loadDocument(workspaceId: string, documentId: string) {
  const response = await storage('/object/authenticated/' + knowledgeBucket + '/' + documentStorageKey(workspaceId, documentId));
  if (!response.ok) throw new Error('The original could not be read from private storage.');
  return new Uint8Array(await response.arrayBuffer());
}

export async function removeDocument(workspaceId: string, documentId: string) {
  await ensureBucket();
  const response = await storage('/object/' + knowledgeBucket, {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefixes: [documentStorageKey(workspaceId, documentId)] }),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error('The original could not be removed from private storage.');
}

// Return whether this workspace's entire prefix is clear. Each call removes one bounded batch.
export async function clearDocumentPrefix(workspaceId:string) {
  await ensureBucket();
  const response=await storage('/object/list/'+knowledgeBucket,{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({prefix:workspaceId,limit:50,sortBy:{column:'name',order:'asc'}}),
  });
  if(!response.ok) throw new Error('Private document storage could not be listed.');
  const entries=await response.json() as {name:string}[];
  if(!entries.length) return true;
  if(entries.some(entry=>!/^[0-9a-f-]{36}$/i.test(entry.name))) throw new Error('Unexpected object in a demo storage prefix.');
  const removed=await storage('/object/'+knowledgeBucket,{
    method:'DELETE',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({prefixes:entries.map(entry=>documentStorageKey(workspaceId,entry.name))}),
  });
  await removed.body?.cancel();
  if(!removed.ok) throw new Error('Private demo files could not be cleared.');
  return false;
}
