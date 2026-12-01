// Conector de Google Drive. Permiso mínimo «drive.file»: solo ve los archivos que crea Paperbook,
// guardados en la carpeta «Paperbook» de tu Drive.
import { GOOGLE_CLIENT_ID, GOOGLE_DESKTOP_CLIENT_ID, GOOGLE_DESKTOP_CLIENT_SECRET } from '../config.js';
import { AuthError, tokens, httpError } from '../oauth.js';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER = 'Paperbook';
const native = () => window.paperbookNative;
const own = (k) => localStorage.getItem('pb.key.' + k) || '';

let gis = null;
function loadGis() {
  return (gis ??= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.onload = res;
    s.onerror = () => { gis = null; rej(new Error('No se pudo cargar el inicio de sesión de Google (¿sin conexión?).')); };
    document.head.append(s);
  }));
}

export default {
  id: 'google',
  label: 'Google Drive',
  where: 'la carpeta «Paperbook» de tu Google Drive',

  get clientId() { return native() ? own('google-desktop') || GOOGLE_DESKTOP_CLIENT_ID : own('google') || GOOGLE_CLIENT_ID; },
  get clientSecret() { return own('google-desktop-secret') || GOOGLE_DESKTOP_CLIENT_SECRET; },
  configured() { return !!this.clientId; },

  /** Abre la ventana de Google. Debe llamarse desde un toque del usuario. */
  async connect() {
    if (native()) {
      let r;
      try { r = await native().oauth.login({ clientId: this.clientId, clientSecret: this.clientSecret }); } catch (e) {
        throw new AuthError(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
      }
      return this.keep(r);
    }
    await loadGis();
    const r = await new Promise((res, rej) => {
      google.accounts.oauth2.initTokenClient({
        client_id: this.clientId,
        scope: SCOPE,
        callback: (x) => (x.error ? rej(new AuthError(x.error_description || x.error)) : res(x)),
        error_callback: (e) => rej(new AuthError(e?.message || 'Inicio de sesión cancelado.')),
      }).requestAccessToken({ prompt: '' });
    });
    this.keep(r);
  },

  keep(r) {
    if (!r?.access_token) throw new AuthError('Vuelve a conectar con Google Drive.');
    tokens.set('google', { access: r.access_token, exp: Date.now() + (r.expires_in || 3600) * 1000 });
  },

  /** En el navegador, Google no da credenciales de larga duración: tras ~1 hora hay que reconectar. */
  async token() {
    const t = tokens.get('google');
    if (t?.access && t.exp > Date.now() + 60_000) return t.access;
    if (native()) {
      const r = await native().oauth.token({ clientId: this.clientId, clientSecret: this.clientSecret });
      this.keep(r);
      return tokens.get('google').access;
    }
    throw new AuthError('La sesión de Google Drive caducó. Toca «Reconectar».');
  },

  disconnect() {
    native()?.oauth.logout();
    const t = tokens.get('google');
    if (t?.access && window.google?.accounts) google.accounts.oauth2.revoke(t.access, () => {});
    tokens.clear('google');
    localStorage.removeItem('pb.gfolder');
  },

  async req(url, opts = {}) {
    const t = await this.token();
    const r = await fetch(url, { ...opts, headers: { ...opts.headers, Authorization: 'Bearer ' + t } });
    if (r.status === 401) tokens.clear('google');
    if (!r.ok) {
      let msg;
      try { msg = (await r.json()).error?.message; } catch {}
      throw httpError('Google Drive', r.status, msg);
    }
    return r;
  },

  async folder() {
    let id = localStorage.getItem('pb.gfolder');
    if (id) return id;
    const q = encodeURIComponent(`name='${FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
    const found = await (await this.req(`${API}/files?q=${q}&fields=files(id)&orderBy=createdTime`)).json();
    id = found.files?.[0]?.id;
    if (!id) {
      id = (await (await this.req(`${API}/files?fields=id`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: FOLDER, mimeType: 'application/vnd.google-apps.folder' }),
      })).json()).id;
    }
    localStorage.setItem('pb.gfolder', id);
    return id;
  },

  async list() {
    let folderId;
    try { folderId = await this.folder(); } catch (e) { if (e.status === 404) localStorage.removeItem('pb.gfolder'); throw e; }
    const out = [];
    let pageToken = '';
    do {
      const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
      const r = await (await this.req(`${API}/files?q=${q}&pageSize=1000&fields=nextPageToken,files(id,name,modifiedTime,appProperties)` +
        (pageToken ? `&pageToken=${pageToken}` : ''))).json();
      for (const f of r.files || []) {
        out.push({ ref: f.id, name: f.name, rev: f.modifiedTime, pbId: f.appProperties?.pbId, kind: f.appProperties?.kind });
      }
      pageToken = r.nextPageToken;
    } while (pageToken);
    return out;
  },

  async read(ref) {
    return (await this.req(`${API}/files/${ref}?alt=media`)).blob();
  },

  /** Crea (sin ref) o reemplaza (con ref) un archivo. Devuelve { ref, rev }. */
  async write(f, blob, ref) {
    const meta = ref ? {} : { name: f.name, parents: [await this.folder()], appProperties: { pbId: f.pbId, kind: f.kind } };
    const fields = 'fields=id,modifiedTime';
    const base = ref ? `${UPLOAD}/files/${ref}` : `${UPLOAD}/files`;
    const method = ref ? 'PATCH' : 'POST';
    const mime = blob.type || 'application/octet-stream';
    let j;
    if (blob.size <= 4.5e6) {
      const b = 'pb' + Math.random().toString(36).slice(2);
      const body = new Blob([
        `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
        `--${b}\r\nContent-Type: ${mime}\r\n\r\n`, blob, `\r\n--${b}--`,
      ]);
      j = await (await this.req(`${base}?uploadType=multipart&${fields}`, { method, headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body })).json();
    } else {
      const start = await this.req(`${base}?uploadType=resumable&${fields}`, {
        method, headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': mime }, body: JSON.stringify(meta),
      });
      const loc = start.headers.get('Location');
      if (!loc) throw new Error('Google Drive no devolvió la dirección de subida.');
      j = await (await this.req(loc, { method: 'PUT', headers: { 'Content-Type': mime }, body: blob })).json();
    }
    return { ref: j.id, rev: j.modifiedTime };
  },

  async remove(ref) {
    try { await this.req(`${API}/files/${ref}`, { method: 'DELETE' }); } catch (e) { if (e.status !== 404) throw e; }
  },
};
