import { useEffect,useState } from 'react';
import { BookOpen,FileText } from 'lucide-react';
import { Link,useSearchParams } from 'react-router-dom';
import { documentLimit,portfolioKnowledgeQuestions,type KnowledgeDocument,type KnowledgePassage } from '@leadforge/shared';
import { knowledgeHref,knowledgeLabel,request,useAccount,useData,useWorkspaceApi } from '../client';
import { Btn,Empty,Failure,Field,FormModal,Heading,Loading,Modal,Status,dateLabel,useAction } from '../ui';

export function Knowledge(){
  const api=useWorkspaceApi();
  const {portfolioGemini}=useAccount();
  const query=useData<KnowledgeDocument[]>('/documents');
  const [params,setParams]=useSearchParams();
  const [upload,setUpload]=useState(false);
  const [remove,setRemove]=useState<KnowledgeDocument|null>(null);
  const [progress,setProgress]=useState<number|null>(null);
  const [notice,setNotice]=useState('');
  const [search,setSearch]=useState('');
  const [submitted,setSubmitted]=useState('');
  const id=params.get('document');
  const section=params.get('part')||'1';
  const revision=params.get('revision');
  const active=query.data?.find(item=>item.id===id);
  const reader=useData<KnowledgePassage&{hasNext:boolean}>('/documents/'+id+'/chunks/'+section+(revision?'?revision='+encodeURIComponent(revision):''),!!id,0);
  const matches=useData<{passages:KnowledgePassage[];warning?:string}>('/knowledge/search?details=1&q='+encodeURIComponent(submitted),!!submitted,0);
  const canEdit=api.w.role!=='representative';
  const action=useAction();
  useEffect(()=>{
    if(!query.data?.some(item=>['Queued','Processing','Deleting'].includes(item.state)))return;
    const timer=setInterval(()=>void query.refetch(),1200);
    return ()=>clearInterval(timer);
  },[query.data,query.refetch]);
  async function retry(item:KnowledgeDocument){
    await api.fetch('/documents/'+item.id+'/retry',request('POST',{}));await api.refresh();
  }
  return <>
    <Heading title="Knowledge base" sub={portfolioGemini?'Live Gemini embeddings search the private fictional service guide.':'Private workspace documents for cited answers and drafts.'} actions={canEdit&&!portfolioGemini&&<Btn primary onClick={()=>{setProgress(null);setNotice('');setUpload(true);}}>Upload document</Btn>}/>
    <Failure error={query.error||action.error}/>{query.isPending&&<Loading/>}
    {notice&&<p className="notice" role="status">{notice}</p>}
    <section className="panel section knowledge-search">
      {portfolioGemini?<div className="actions" aria-label="Prepared search queries">
        {portfolioKnowledgeQuestions.map(question=><Btn key={question} disabled={matches.isFetching} onClick={()=>{
          if(submitted===question) void matches.refetch();else setSubmitted(question);
        }}>{question}</Btn>)}
      </div>:<form className="form-stack" onSubmit={event=>{event.preventDefault();if(search.trim()===submitted)void matches.refetch();else setSubmitted(search.trim());}}>
        <Field label="Search documents"><input value={search} onChange={event=>setSearch(event.target.value)} minLength={2} maxLength={400} required/></Field>
        <div><Btn type="submit" disabled={search.trim().length<2||matches.isFetching}>Search passages</Btn></div>
      </form>}
      {submitted&&<><Failure error={matches.error}/>{!matches.isFetching&&matches.data?.warning&&<p className="notice" role="status">{matches.data.warning}</p>}
        {matches.isFetching?<Loading/>:!matches.error&&matches.data?.passages.length
        ? matches.data.passages.map(item=><Passage key={item.documentId+':'+item.part} item={item}/>)
        : !matches.error&&<Empty>No matching passages in accessible documents.</Empty>}</>}
    </section>
    <section className="panel section">
      <div className="section-head"><h2>Documents</h2><Link to="/assistant" className="btn">Open assistant</Link></div>
      {query.data?.length?query.data.map(item=><div className="integration-row knowledge-document" key={item.id}>
        <span><FileText size={17}/> <b>{item.name}</b><small className="block muted">{item.error||[dateLabel(item.created_at),item.page_count?item.page_count+' pages':null,item.visibility==='staff'?'Owners and managers':null].filter(Boolean).join(' · ')}</small></span>
        <div className="actions"><Status value={item.state}/>
          {item.state==='Indexed'&&<Btn onClick={()=>setParams({document:item.id})}>Open source</Btn>}
          {canEdit&&['Failed','Indexed'].includes(item.state)&&<Btn disabled={action.busy} onClick={()=>void action.run(()=>retry(item))}>{item.state==='Failed'?'Retry indexing':'Reindex'}</Btn>}
          {canEdit&&item.state==='Indexed'&&<Btn disabled={action.busy} onClick={()=>void action.run(async()=>{
            await api.fetch('/documents/'+item.id,request('PATCH',{visibility:item.visibility==='staff'?'workspace':'staff'}));await api.refresh();
          })}>{item.visibility==='staff'?'Share with workspace':'Make staff only'}</Btn>}
          {canEdit&&item.state!=='Deleting'&&<Btn onClick={()=>setRemove(item)}>{item.state==='Delete failed'?'Retry removal':'Remove'}</Btn>}
        </div>
      </div>):<Empty><BookOpen size={17}/> {portfolioGemini?'The fictional service guide is unavailable. Start a new demo session to restore it.':'Upload a PDF, TXT, or Markdown file to get started.'}</Empty>}
    </section>
    {id&&<Modal title={reader.data?.name||active?.name||'Document source'}
      sub={[reader.data?.page?'Page '+reader.data.page:null,'Passage '+section].filter(Boolean).join(' · ')} onClose={()=>setParams({})} wide footer={<>
      <Btn disabled={Number(section)<=1} onClick={()=>setParams({document:id,part:String(Number(section)-1)})}>Previous passage</Btn>
      <Btn disabled={!reader.data?.hasNext} onClick={()=>setParams({document:id,part:String(Number(section)+1)})}>Next passage</Btn></>}>
      {reader.isFetching?<Loading/>:reader.error?<Failure error={reader.error}/>:<p className="preserve knowledge-preview">{reader.data?.text}</p>}
    </Modal>}
    {upload&&<FormModal title="Upload document" sub="PDF, TXT, or Markdown, up to 8 MB." submit="Upload and index" onClose={()=>setUpload(false)} onSubmit={async form=>{
      const file=form.get('file');
      if(!(file instanceof File)||!file.size)throw new Error('Select a document.');
      if(file.size>documentLimit)throw new Error('Choose a file up to 8 MB.');
      setProgress(0);
      try {
        const result=await api.uploadDocument(file,form.get('visibility')==='staff'?'staff':'workspace',setProgress);
        await api.refresh();setUpload(false);
        setNotice(result.duplicate?'This file already exists with the selected access.':'File uploaded. You can follow indexing in the document list.');
      } finally {setProgress(null);}
    }}>
      <Field label="Document file"><input type="file" name="file" accept=".pdf,.txt,.md,.markdown,application/pdf,text/plain,text/markdown" required/></Field>
      <Field label="Document access"><select name="visibility"><option value="workspace">Workspace members</option><option value="staff">Owners and managers</option></select></Field>
      {progress!==null&&<div className="form-stack"><progress max={100} value={progress} aria-label="Upload progress"/>
        <span role="status">{progress===100?'Saving upload…':'Uploading '+progress+'%'}</span></div>}
    </FormModal>}
    {remove&&<FormModal title="Remove document?" sub={remove.name} submit="Remove document" onClose={()=>setRemove(null)} onSubmit={async()=>{
      await api.fetch('/documents/'+remove.id,request('DELETE'));await api.refresh();setRemove(null);
    }}><p>Its indexed passages will be removed from workspace search.</p></FormModal>}
  </>;
}
function Passage({item}:{item:KnowledgePassage}){
  return <blockquote className="source-quote knowledge-preview">
    <Link to={knowledgeHref(item)} className="text-button">{knowledgeLabel(item)}</Link><p className="preserve">{item.text}</p>
  </blockquote>;
}
