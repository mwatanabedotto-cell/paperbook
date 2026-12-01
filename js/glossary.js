// Glosario personal: un término → su definición.
// Se guarda como un documento oculto ("glossary") cuyas "anotaciones" son las definiciones,
// así viaja con la misma sincronización que el resto (emparejar, copia, Drive) y se fusiona igual.
import { store, newId, emptyAnn, foldText } from './store.js';

export const GLOSSARY_ID = 'glossary';
const KEY = 'defs';

/** Forma comparable de un término: sin acentos, mayúsculas ni signos en los bordes. */
export const termKey = (t) => foldText(String(t || ''))
  .replace(/[­​]/g, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim();

let cache = null; // Map termKey → entrada

function rebuild(ann) {
  const m = new Map();
  const list = (ann?.strokes?.[KEY] || []).filter((e) => e.t === 'def' && e.term && !ann.removed?.[e.id]);
  // si dos dispositivos definieron el mismo término, gana la definición más reciente
  for (const e of list.sort((a, b) => (a.at || 0) - (b.at || 0))) m.set(termKey(e.term), e);
  cache = m;
  return m;
}

store.on((type, d) => {
  if (type === 'ann' && d.id === GLOSSARY_ID) { rebuild(d.ann); store.emit('glossary'); }
});

async function doc() {
  let d = store.docs.get(GLOSSARY_ID);
  if (!d || d.deleted) {
    const now = Date.now();
    d = { id: GLOSSARY_ID, type: 'glossary', title: 'Glosario', createdAt: now, updatedAt: now };
    await store.saveDoc(d);
  }
  return d;
}

export const glossary = {
  async load() {
    if (!cache) rebuild(await store.getAnn(GLOSSARY_ID));
    return cache;
  },

  /** Lista ordenada alfabéticamente. */
  async all() {
    return [...(await this.load()).values()].sort((a, b) => a.term.localeCompare(b.term, 'es'));
  },

  async lookup(text) {
    const k = termKey(text);
    return k ? (await this.load()).get(k) || null : null;
  },

  /** Términos para marcar en el texto (los muy cortos se omiten para no llenar la página de marcas). */
  async keys() {
    return [...(await this.load()).keys()].filter((k) => k.length >= 3);
  },

  async set(term, def) {
    term = String(term).replace(/\s+/g, ' ').trim().slice(0, 120);
    def = String(def).trim().slice(0, 4000);
    if (!termKey(term) || !def) return null;
    const d = await doc();
    const ann = structuredClone(await store.getAnn(GLOSSARY_ID)) || emptyAnn();
    ann.strokes[KEY] ||= [];
    const k = termKey(term);
    const old = ann.strokes[KEY].filter((e) => termKey(e.term) === k);
    for (const e of old) ann.removed[e.id] = Date.now();
    ann.strokes[KEY] = ann.strokes[KEY].filter((e) => termKey(e.term) !== k);
    const entry = { id: newId(), t: 'def', term, def, at: Date.now() };
    ann.strokes[KEY].push(entry);
    await store.putAnn(GLOSSARY_ID, ann, { replaced: true });
    d.updatedAt = Date.now();
    await store.saveDoc(d);
    store.emit('ops', { id: GLOSSARY_ID, add: [{ key: KEY, s: entry }], del: old.map((e) => e.id) });
    return entry;
  },

  async remove(term) {
    const d = await doc();
    const ann = structuredClone(await store.getAnn(GLOSSARY_ID)) || emptyAnn();
    const k = termKey(term);
    const gone = (ann.strokes[KEY] || []).filter((e) => termKey(e.term) === k);
    if (!gone.length) return;
    for (const e of gone) ann.removed[e.id] = Date.now();
    ann.strokes[KEY] = ann.strokes[KEY].filter((e) => termKey(e.term) !== k);
    await store.putAnn(GLOSSARY_ID, ann, { replaced: true });
    d.updatedAt = Date.now();
    await store.saveDoc(d);
    store.emit('ops', { id: GLOSSARY_ID, add: [], del: gone.map((e) => e.id) });
  },
};
