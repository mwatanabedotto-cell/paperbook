// Sincronización en la nube: un mismo motor para Google Drive, Dropbox y OneDrive.
// Cada documento son dos archivos en la carpeta de la app: el original (PDF, imagen, HTML)
// y «Título [id].paperbook.json» con sus datos y anotaciones, que se fusionan trazo a trazo.
import { store, noContent, mergeAnn, emptyAnn } from './store.js';
import { makeThumb } from './viewer.js';
import { indexSoon } from './search.js';
import { AuthError, takeRedirect } from './oauth.js';
import google from './clouds/google.js';
import dropbox from './clouds/dropbox.js';
import onedrive from './clouds/onedrive.js';

const SYNCED = ['title', 'type', 'mime', 'folder', 'createdAt', 'updatedAt', 'size', 'sourceUrl', 'pages', 'paper', 'tags', 'space', 'deleted'];
const META = '.paperbook.json';

const ls = {
  get: (k) => localStorage.getItem('pb.' + k),
  set: (k, v) => (v == null ? localStorage.removeItem('pb.' + k) : localStorage.setItem('pb.' + k, v)),
};

const safeTitle = (t) => String(t || 'Documento').replace(/[\\/:*?"<>|[\]\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Documento';
function extOf(d) {
  return { pdf: '.pdf', web: '.html' }[d.type]
    || { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' }[d.mime] || '.bin';
}
const metaName = (d) => `${safeTitle(d.title)} [${d.id}]${META}`;
const contentName = (d) => `${safeTitle(d.title)} [${d.id}]${extOf(d)}`;
/** «Título [id].ext» → { pbId, kind } */
function parseName(name) {
  const m = /\[([0-9a-z]{4,32})\](\.[^.[\]]+(?:\.json)?)$/i.exec(name || '');
  if (!m) return null;
  return { pbId: m[1], kind: m[2].toLowerCase() === META ? 'meta' : 'content' };
}

export const cloud = {
  providers: { google, dropbox, onedrive },
  state: 'off', // off | idle | syncing | error | auth
  message: '',
  lastSync: +ls.get('lastSync') || 0,
  onState: () => {},

  get provId() { return ls.get('cloud') || ''; },
  get P() { return this.providers[this.provId] || null; },
  get label() { return this.P?.label || 'la nube'; },
  get connected() { return !!this.P && ls.get('cloudOn') === '1'; },

  setState(state, message = '') {
    this.state = state;
    this.message = message;
    this.onState();
  },

  init() {
    this.setState(this.connected ? 'idle' : 'off');
  },

  /** Conectar con un servicio. Debe llamarse desde un toque (abre su ventana de inicio de sesión). */
  async connect(id) {
    const P = this.providers[id];
    if (!P) throw new Error('Servicio desconocido.');
    if (!P.configured()) throw new Error(`${P.label} aún no está configurado en esta app.`);
    if (this.provId && this.provId !== id) this.disconnect();
    ls.set('cloud', id);
    await P.connect(); // en Dropbox y OneDrive (navegador) la página se va y vuelve: sigue en resume()
    ls.set('cloudOn', '1');
    this.setState('idle');
    return this.sync();
  },

  /** Al arrancar: terminar un inicio de sesión que volvió de Dropbox u OneDrive. */
  async resume() {
    const r = takeRedirect();
    if (!r) return null;
    const P = this.providers[r.prov];
    if (!P) return null;
    if (r.error) { this.setState('error', `${P.label}: ${r.error}`); return { error: r.error, label: P.label }; }
    try {
      await P.exchange(r.code, r.verifier);
      ls.set('cloud', r.prov);
      ls.set('cloudOn', '1');
      this.setState('idle');
      this.sync().catch(() => {});
      return { ok: true, label: P.label };
    } catch (e) {
      this.setState('error', e.message || String(e));
      return { error: e.message, label: P.label };
    }
  },

  disconnect() {
    try { this.P?.disconnect(); } catch {}
    ls.set('cloudOn', null);
    this.setState('off');
  },

  // ---------- sincronización ----------
  schedule(ms = 4000) {
    if (!this.connected) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.sync().catch(() => {}), ms);
  },

  async sync() {
    if (!this.connected) return;
    if (this.running) { this.again = true; return this.running; }
    if (!navigator.onLine) return this.setState('error', 'Sin conexión. Se sincronizará al volver a estar en línea.');
    this.setState('syncing');
    this.running = (async () => {
      try {
        await this.syncOnce();
        this.lastSync = Date.now();
        ls.set('lastSync', this.lastSync);
        this.setState('idle');
      } catch (e) {
        console.warn('sync', e);
        if (e instanceof AuthError) this.setState('auth', e.message || `Vuelve a conectar ${this.label}.`);
        else this.setState('error', e.message || 'Error de sincronización.');
        throw e;
      } finally {
        this.running = null;
        if (this.again) { this.again = false; this.schedule(1500); }
      }
    })();
    return this.running;
  },

  async syncOnce() {
    const P = this.P;
    const remote = new Map();
    for (const f of await P.list()) {
      const k = f.pbId ? { pbId: f.pbId, kind: f.kind } : parseName(f.name);
      if (!k?.pbId) continue;
      const r = remote.get(k.pbId) || {};
      r[k.kind === 'meta' ? 'meta' : 'content'] = f;
      remote.set(k.pbId, r);
    }
    const ids = new Set([...remote.keys(), ...store.docs.keys()]);
    let failures = 0, lastErr;
    for (const id of ids) {
      try {
        await this.syncDoc(P, id, remote.get(id) || {});
      } catch (e) {
        if (e instanceof AuthError) throw e;
        failures++;
        lastErr = e;
        console.warn('sync doc', id, e);
      }
    }
    if (failures) throw new Error(`${failures} documento(s) no se pudieron sincronizar: ${lastErr.message}`);
  },

  /** Estado de un documento en el servicio actual. */
  st(L, P) {
    L.cloud ||= {};
    return (L.cloud[P.id] ||= {});
  },

  async syncDoc(P, id, R) {
    let L = store.docs.get(id);

    // 1) traer cambios del servicio y fusionarlos
    if (R.meta && (!L || this.st(L, P).metaRev !== R.meta.rev)) {
      const rj = JSON.parse(await (await P.read(R.meta.ref)).text());
      if (!L) {
        if (rj.doc.deleted) return;
        L = { id, ...rj.doc, noBlob: !noContent(rj.doc.type), rev: 0, dirty: false };
        await store.putAnn(id, rj.ann || emptyAnn());
      } else {
        const wasDirty = L.dirty;
        if ((rj.doc.updatedAt || 0) > (L.updatedAt || 0)) {
          for (const k of ['title', 'folder', 'paper', 'tags', 'space', 'updatedAt']) L[k] = rj.doc[k];
        }
        L.pages = Math.max(L.pages || 0, rj.doc.pages || 0) || undefined;
        L.deleted = L.deleted || rj.doc.deleted || undefined;
        if (!L.deleted) await store.putAnn(id, mergeAnn(await store.getAnn(id), rj.ann), { replaced: true });
        L.dirty = wasDirty;
      }
      Object.assign(this.st(L, P), { metaRef: R.meta.ref, metaRev: R.meta.rev });
      await store.saveDoc(L, { local: true });
    }
    if (!L) return; // contenido huérfano: se ignora
    const S = this.st(L, P);

    // 2) documento eliminado
    if (L.deleted) {
      if (R.content) await P.remove(R.content.ref);
      if (!R.meta && !S.metaRef) return localStorage.getItem('pb.p2p') || L.space ? undefined : store.purgeDoc(id);
      await store.delBlob(id);
      await store.delAnn(id);
      await store.delText(id);
      if (L.dirty || !R.meta) await this.pushMeta(P, L, null, R);
      return;
    }

    // 3) contenido (PDF, imagen, HTML): se sube una vez y se descarga si falta
    if (!noContent(L.type)) {
      if (R.content && L.noBlob) {
        const blob = await P.read(R.content.ref);
        const typed = blob.type === L.mime ? blob : new Blob([blob], { type: L.mime });
        await store.putBlob(id, typed);
        L.noBlob = false;
        L.thumb = await makeThumb(L.type, typed);
        S.contentRef = R.content.ref;
        await store.saveDoc(L, { local: true });
        indexSoon(L);
      } else if (!R.content && !L.noBlob) {
        const blob = await store.getBlob(id);
        if (blob) {
          const up = await P.write({ name: contentName(L), pbId: id, kind: 'content' }, new Blob([blob], { type: L.mime || blob.type }));
          S.contentRef = up.ref;
          await store.saveDoc(L, { local: true });
        }
      }
    }

    // 4) datos y anotaciones
    if (L.dirty || !R.meta) await this.pushMeta(P, L, await store.getAnn(id), R);
  },

  async pushMeta(P, L, ann, R) {
    const rev = L.rev;
    const S = this.st(L, P);
    const doc = {};
    for (const k of SYNCED) if (L[k] != null) doc[k] = L[k];
    const body = new Blob([JSON.stringify({ v: 1, doc, ann })], { type: 'application/json' });
    const f = { name: metaName(L), pbId: L.id, kind: 'meta' };
    const ref = R.meta?.ref || S.metaRef;
    let up;
    try {
      up = await P.write(f, body, ref);
    } catch (e) {
      if (!ref || (e.status !== 404 && e.status !== 409)) throw e;
      up = await P.write(f, body); // el archivo ya no existe: crearlo de nuevo
    }
    Object.assign(S, { metaRef: up.ref, metaRev: up.rev });
    if (L.rev === rev) L.dirty = false;
    await store.saveDoc(L, { local: true });
  },
};
