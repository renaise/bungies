const db = new Promise((resolve, reject) => {
  const req = indexedDB.open('bungies-library', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('library');
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
const blank = () => ({ sources: [], entries: [] });
async function access(change) {
  const conn = await db;
  return new Promise((resolve, reject) => {
    const tx = conn.transaction('library', change ? 'readwrite' : 'readonly');
    const store = tx.objectStore('library'), req = store.get('state');
    let result, error;
    req.onsuccess = () => {
      const state = req.result || blank();
      try {
        result = change ? change(state) : state;
        if (change) store.put(state, 'state');
      } catch (e) { error = e; tx.abort(); }
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = tx.onerror = () => reject(error || tx.error || Error('Could not store the library in this browser.'));
  });
}
export async function getSource(id) {
  return (await access()).sources.find(s => s.id === id);
}
async function extract(file, pdf) {
  let documents;
  if (pdf) {
    const lib = await import('./vendor/pdf.mjs');
    lib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.mjs', import.meta.url).href;
    const task = lib.getDocument({data:await file.arrayBuffer(),isEvalSupported:false,enableXfa:false});
    try {
      const doc = await task.promise;
      if (doc.numPages > 250) throw Error('Split PDFs longer than 250 pages before importing.');
      documents = [];
      for(let i=1;i<=doc.numPages;i++){
        const content = await (await doc.getPage(i)).getTextContent();
        documents.push(content.items.map(x => 'str' in x ? x.str + (x.hasEOL ? '\n' : ' ') : '').join(''));
      }
    } finally { await task.destroy(); }
  } else documents = [await file.text()];
  const drafts = [];
  let heading = '';
  for (const [p,text] of documents.entries()) {
    let lines = [], start = 0;
    const flush = () => {
      const evidence = lines.join('\n').trim();
      if(evidence) drafts.push({ evidence,body:evidence,title:(heading||evidence.split('\n')[0]).slice(0,85),
        page:pdf?p+1:null,locator:pdf?'Page '+(p+1):'Line '+(start+1) });
      lines=[];
    };
    for(const [n,line] of text.split(/\r?\n/).entries()) {
      const h=!pdf && line.match(/^#{1,6}\s+(.+)/);
      if(h){flush();heading=h[1].trim();continue;}
      if(!line.trim()){flush();continue;}
      if(lines.length>=8 || lines.join('\n').length>1000)flush();
      if(!lines.length)start=n;
      lines.push(line);
    }
    flush();
  }
  return drafts;
}
export async function browserApi(url, x) {
  const route = new URL(url, location.origin);
  if (route.pathname === '/api/upload') {
    const name = String(x.name || 'Untitled note').slice(0,240);
    const pdf = x.file != null && /\.pdf$/i.test(name);
    if(x.file!=null && !/\.(pdf|md|markdown|txt)$/i.test(name)) throw Error('Choose a PDF, Markdown or TXT file.');
    const file = new Blob([x.file==null?String(x.note||''):Uint8Array.from(atob(x.file), c=>c.charCodeAt(0))],{type:pdf?'application/pdf':'text/plain'});
    if (!file.size || file.size > 10*1024*1024) throw Error('Source must be between 1 byte and 10 MB.');
    const drafts = await extract(file,pdf);
    if(!drafts.length)throw Error('No selectable text found. Scanned PDFs need OCR first.');
    if(drafts.length>3000)throw Error('Split this source into smaller files.');
    return access(state=>{
      const id=crypto.randomUUID();
      state.sources.push({id,name,pdf,file,bun:['mother','com','dev','intel','ops','prog'].includes(x.bun)?x.bun:'mother'});
      state.entries.push(...drafts.map(d=>({...d,id:crypto.randomUUID(),sourceId:id,status:'draft'})));
      return {count:drafts.length};
    });
  }
  if(route.pathname==='/api/review')return access(state=>{
    const e=state.entries.find(e=>e.id===x.id&&e.status==='draft');
    if(!e||!['approved','rejected'].includes(x.status))throw Error('Draft or decision not found.');
    if(x.status==='approved'){
      e.title=String(x.title||'').trim(); e.body=String(x.body||'').trim();
      if(!e.title||!e.body||e.title.length>240||e.body.length>100000)throw Error('Enter a title and entry text within the field limits.');
    }
    e.status=x.status;
    return {ok:true};
  });
  const state=await access();
  if(route.pathname==='/api/library')return {entries:state.entries.filter(e=>e.status==='draft'),sources:state.sources.map(({id,name,pdf})=>({id,name,pdf}))};
  if(route.pathname==='/api/search'){
    const words=(route.searchParams.get('q')||'').toLowerCase().trim().split(/\s+/).filter(Boolean), bun=route.searchParams.get('bun');
    return state.entries.filter(e=>e.status==='approved'&&(!bun||bun==='mother'||state.sources.find(s=>s.id===e.sourceId)?.bun===bun)&&words.every(w=>(e.title+' '+e.body+' '+state.sources.find(s=>s.id===e.sourceId)?.name).toLowerCase().includes(w)));
  }
  throw Error('Unknown library action.');
}
