// The whole library lives in this browser's IndexedDB: sources, entries,
// each bunny's instructions, and every chat thread. Nothing is uploaded
// except the excerpts sent to the chat Worker with a question.
export const BUNS = ['mother', 'com', 'dev', 'intel', 'ops', 'prog'];

const db = new Promise((resolve, reject) => {
  const req = indexedDB.open('bungies-library', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('library');
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
const blank = () => ({ sources: [], entries: [], buns: {}, threads: [] });
async function access(change) {
  await seeded;
  return raw(change);
}
async function raw(change) {
  const conn = await db;
  return new Promise((resolve, reject) => {
    const tx = conn.transaction('library', change ? 'readwrite' : 'readonly');
    const store = tx.objectStore('library'), req = store.get('state');
    let result, error;
    req.onsuccess = () => {
      const state = Object.assign(blank(), req.result);
      try {
        result = change ? change(state) : state;
        if (change) store.put(state, 'state');
      } catch (e) { error = e; tx.abort(); }
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = tx.onerror = () => reject(error || tx.error || Error('Could not store the library in this browser.'));
  });
}
const shelf = b => BUNS.includes(b) ? b : 'mother';

// The established knowledge base: seed/ is generated from the bungees roster (seed.mjs).
// It loads as approved entries on a visitor's first open, and again only when the roster's
// version changes; then the old seeded sources are replaced. Uploads are never touched.
const seeded = (async () => {
  try {
    const manifest = await (await fetch(new URL('./seed/seed.json', import.meta.url))).json();
    if ((await raw()).seed === manifest.version) return;
    const shelves = [];
    for (const s of manifest.shelves) {
      const text = await (await fetch(new URL('./seed/' + s.name, import.meta.url))).text();
      shelves.push({ ...s, text, drafts: await extract(new Blob([text], { type: 'text/plain' }), false) });
    }
    await raw(state => {
      const old = new Set(state.sources.filter(x => x.seed).map(x => x.id));
      state.sources = state.sources.filter(x => !old.has(x.id));
      state.entries = state.entries.filter(e => !old.has(e.sourceId));
      for (const s of shelves) {
        const id = crypto.randomUUID();
        state.sources.push({ id, name: s.name, pdf: false, file: new Blob([s.text], { type: 'text/plain' }), bun: shelf(s.bun), seed: manifest.version });
        state.entries.push(...s.drafts.map(d => ({ ...d, id: crypto.randomUUID(), sourceId: id, status: 'approved' })));
      }
      state.seed = manifest.version;
    });
  } catch (e) { console.warn('The starting knowledge base could not load:', e); }
})();
const sees = (bun, source) => bun === 'mother' || source?.bun === bun;

async function extract(file, pdf) {
  let documents;
  if (pdf) {
    const lib = await import('./vendor/pdf.mjs');
    lib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.mjs', import.meta.url).href;
    const task = lib.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false, enableXfa: false });
    try {
      const doc = await task.promise;
      if (doc.numPages > 250) throw Error('Split PDFs longer than 250 pages before importing.');
      documents = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const content = await (await doc.getPage(i)).getTextContent();
        documents.push(content.items.map(x => 'str' in x ? x.str + (x.hasEOL ? '\n' : ' ') : '').join(''));
      }
    } finally { await task.destroy(); }
  } else documents = [await file.text()];
  const drafts = [];
  let heading = '';
  for (const [p, text] of documents.entries()) {
    let lines = [], start = 0;
    const flush = () => {
      const evidence = lines.join('\n').trim();
      if (evidence) drafts.push({ evidence, body: evidence, title: (heading || evidence.split('\n')[0]).slice(0, 85),
        page: pdf ? p + 1 : null, locator: pdf ? 'Page ' + (p + 1) : 'Line ' + (start + 1) });
      lines = [];
    };
    for (const [n, line] of text.split(/\r?\n/).entries()) {
      const h = !pdf && line.match(/^#{1,6}\s+(.+)/);
      if (h) { flush(); heading = h[1].trim(); continue; }
      if (!line.trim()) { flush(); continue; }
      if (lines.length >= 8 || lines.join('\n').length > 1000) flush();
      if (!lines.length) start = n;
      lines.push(line);
    }
    flush();
  }
  return drafts;
}

export async function addFile(file, bun) {
  const name = String(file.name || 'Untitled').slice(0, 240);
  if (!/\.(pdf|md|markdown|txt)$/i.test(name)) throw Error('Choose a PDF, Markdown or TXT file.');
  if (!file.size || file.size > 10 * 1024 * 1024) throw Error('Files must be under 10 MB.');
  const pdf = /\.pdf$/i.test(name);
  const drafts = await extract(file, pdf);
  if (!drafts.length) throw Error('No selectable text found. Scanned PDFs need OCR first.');
  if (drafts.length > 3000) throw Error('Split this file into smaller files.');
  const blob = new Blob([await file.arrayBuffer()], { type: pdf ? 'application/pdf' : 'text/plain' });
  return access(state => {
    const id = crypto.randomUUID();
    state.sources.push({ id, name, pdf, file: blob, bun: shelf(bun) });
    state.entries.push(...drafts.map(d => ({ ...d, id: crypto.randomUUID(), sourceId: id, status: 'draft' })));
    return drafts.length;
  });
}

export async function library() {
  const s = await access();
  return { drafts: s.entries.filter(e => e.status === 'draft'),
    sources: s.sources.map(({ id, name, pdf, bun }) => ({ id, name, pdf, bun: shelf(bun),
      approved: s.entries.filter(e => e.sourceId === id && e.status === 'approved').length })) };
}

export function review(id, status, title, body) {
  return access(state => {
    const e = state.entries.find(e => e.id === id && e.status === 'draft');
    if (!e || !['approved', 'rejected'].includes(status)) throw Error('Draft not found.');
    if (status === 'approved') {
      e.title = String(title || '').trim(); e.body = String(body || '').trim();
      if (!e.title || !e.body || e.title.length > 240 || e.body.length > 100000) throw Error('Enter a title and entry text within the field limits.');
    }
    e.status = status;
  });
}

export async function getSource(id) {
  return (await access()).sources.find(s => s.id === id);
}

// Contexts: what each bunny holds and how it should answer.
export async function context(bun) {
  const s = await access();
  return { instructions: s.buns[shelf(bun)]?.instructions || '',
    sources: s.sources.filter(x => sees(shelf(bun), { bun: shelf(x.bun) })).map(({ id, name, bun }) => ({ id, name, bun: shelf(bun),
      approved: s.entries.filter(e => e.sourceId === id && e.status === 'approved').length })) };
}
export function setInstructions(bun, text) {
  return access(state => { state.buns[shelf(bun)] = { instructions: String(text || '').slice(0, 4000) }; });
}
export function moveSource(id, bun) {
  return access(state => { const s = state.sources.find(s => s.id === id); if (!s) throw Error('Source not found.'); s.bun = shelf(bun); });
}
export function removeSource(id) {
  return access(state => {
    state.sources = state.sources.filter(s => s.id !== id);
    state.entries = state.entries.filter(e => e.sourceId !== id);
  });
}

// Retrieval: the approved entries on a bunny's shelf that best match a question.
// Common words match every entry, so they don't count.
const STOP = new Set('the and for are but not you your all any can was one our out get has had have how who what when where which why with this that these those from does did into they them their there then than its it\'s will would should could about over also just only some more most very each every'.split(' '));
export async function retrieve(bun, question, limit = 8) {
  const s = await access();
  const names = new Map(s.sources.map(x => [x.id, x]));
  const words = (String(question).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []).filter(w => !STOP.has(w));
  const pool = s.entries.filter(e => e.status === 'approved' && sees(shelf(bun), { bun: shelf(names.get(e.sourceId)?.bun) }));
  const scored = pool.map(e => {
    const title = e.title.toLowerCase(), body = e.body.toLowerCase();
    return { e, score: words.reduce((n, w) => n + (title.includes(w) ? 3 : 0) + (body.split(w).length - 1), 0) };
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
  let budget = 16000;
  const out = [];
  const said = new Set(); // every desk shelf carries the same rules; mother should cite each once
  for (const { e } of scored) {
    if (out.length >= limit || budget <= 0) break;
    const key = e.title + '\n' + e.body; if (said.has(key)) continue; said.add(key);
    const body = e.body.slice(0, Math.min(2000, budget));
    budget -= body.length;
    out.push({ title: e.title, body, source: names.get(e.sourceId)?.name || 'Source', locator: e.locator,
      sourceId: e.sourceId, page: e.page, evidence: e.evidence });
  }
  return out;
}

// Threads: each bunny keeps its own conversations.
export async function threads(bun) {
  return (await access()).threads.filter(t => t.bun === shelf(bun))
    .sort((a, b) => b.updated - a.updated).map(({ id, title, updated }) => ({ id, title, updated }));
}
export async function thread(id) {
  return (await access()).threads.find(t => t.id === id) || null;
}
export function saveThread(t) {
  return access(state => {
    const i = state.threads.findIndex(x => x.id === t.id);
    const copy = { id: t.id, bun: shelf(t.bun), title: String(t.title || 'New thread').slice(0, 80), messages: t.messages, updated: Date.now() };
    if (i < 0) state.threads.push(copy); else state.threads[i] = copy;
  });
}
export function deleteThread(id) {
  return access(state => { state.threads = state.threads.filter(t => t.id !== id); });
}
