import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface TextPage { page: number | null; text: string }
const maxPages = 100;
const maxText = 240_000;
const chunkLength = 1800;
const overlap = 240;

export async function extractDocument(bytes: Uint8Array, mediaType: string): Promise<TextPage[]> {
  if (mediaType!=='application/pdf') {
    let text: string;
    try { text=new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
    catch { throw new Error('The text file must use UTF-8 encoding.'); }
    if (text.includes('\0')) throw new Error('The file contains binary data. Choose a readable document.');
    if (text.length>maxText) throw new Error('The document exceeds the extracted text limit.');
    return [{page:null,text}];
  }
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const installedModule=import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs');
  const assetRoot=fileURLToPath(new URL('../..',installedModule));
  const task=getDocument({
    data:bytes, isEvalSupported:false, stopAtErrors:true, useWasm:false,
    standardFontDataUrl:join(assetRoot,'standard_fonts')+'/',
    cMapUrl:join(assetRoot,'cmaps')+'/',cMapPacked:true,
  });
  try {
    let pdf;
    try { pdf=await task.promise; }
    catch(error) {
      if (error instanceof Error && error.name==='PasswordException') throw new Error('The PDF is encrypted. Upload an unlocked copy.');
      throw new Error('The PDF could not be read. Upload a valid, text-based PDF.');
    }
    if (pdf.numPages>maxPages) throw new Error('The PDF exceeds the 100-page limit.');
    let total=0;
    const pages: TextPage[]=[];
    for (let page=1;page<=pdf.numPages;page++) {
      const source=await pdf.getPage(page);
      const content=await source.getTextContent();
      const text=content.items.map(item=>'str' in item ? item.str+(item.hasEOL?'\n':' ') : '').join('');
      total+=text.length;
      if (total>maxText) throw new Error('The document exceeds the extracted text limit.');
      pages.push({page,text});
      source.cleanup();
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

export function documentPassages(pages: TextPage[]) {
  const passages: (TextPage & {hash:string})[]=[];
  for (const page of pages) {
    const text=page.text.replace(/\r\n?/g,'\n').replace(/[^\S\n]+/g,' ').replace(/\n{3,}/g,'\n\n').trim();
    let start=0;
    while (start<text.length) {
      const limit=Math.min(start+chunkLength,text.length);
      const window=text.slice(start,limit);
      const naturalBreak=Math.max(window.lastIndexOf('\n\n'),window.lastIndexOf('. ')+1,window.lastIndexOf('\n'));
      const wordBreak=window.lastIndexOf(' ');
      const boundary=naturalBreak>=1000?naturalBreak:wordBreak>=1000?wordBreak:window.length;
      const end=limit===text.length?limit:start+boundary;
      const passage=text.slice(start,end).trim();
      if (passage) passages.push({page:page.page,text:passage,hash:createHash('sha256').update(passage).digest('hex')});
      if (passages.length>180) throw new Error('The document exceeds the 180-passage limit.');
      if (end===text.length) break;
      const overlapStart=text.indexOf(' ',end-overlap);
      start=overlapStart>=end-overlap&&overlapStart<end?overlapStart+1:end-overlap;
    }
  }
  if (!passages.length) throw new Error('The file has no readable text. Scanned PDFs require OCR before upload.');
  return passages;
}
