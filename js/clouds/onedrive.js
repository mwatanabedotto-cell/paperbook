// Conector de Microsoft OneDrive (cuentas personales y de trabajo o estudios).
// Permiso «Files.ReadWrite.AppFolder»: solo la carpeta «Aplicaciones/Paperbook».
import { ONEDRIVE_CLIENT_ID } from '../config.js';
import { authorize, redirectUri, tokenRequest, tokens, validToken, httpError } from '../oauth.js';

const LOGIN = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const G = 'https://graph.microsoft.com/v1.0/me/drive';
const SCOPE = 'Files.ReadWrite.AppFolder offline_access';
const CHUNK = 320 * 1024 * 10; // las subidas por partes van en múltiplos de 320 KiB

export default {
  id: 'onedrive',
  label: 'OneDrive',
  where: 'la carpeta «Aplicaciones/Paperbook» de tu OneDrive',

  get clientId() { return localStorage.getItem('pb.key.onedrive') || ONEDRIVE_CLIENT_ID; },
  configured() { return !!this.clientId; },

  async connect() {
    const { code, verifier } = await authorize('onedrive', LOGIN + '/authorize', {
      client_id: this.clientId, scope: SCOPE, response_mode: 'query', prompt: 'select_account',
    });
    await this.exchange(code, verifier);
  },

  async exchange(code, verifier) {
    const j = await tokenRequest(LOGIN + '/token', {
      client_id: this.clientId, grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri(), scope: SCOPE,
    });
    tokens.set('onedrive', { access: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000, refresh: j.refresh_token });
  },

  token() {
    return validToken('onedrive', (refresh) => tokenRequest(LOGIN + '/token', {
      client_id: this.clientId, grant_type: 'refresh_token', refresh_token: refresh, scope: SCOPE,
    }));
  },

  disconnect() { tokens.clear('onedrive'); },

  async req(url, opts = {}) {
    const t = await this.token();
    const r = await fetch(url, { ...opts, headers: { ...opts.headers, Authorization: 'Bearer ' + t } });
    if (r.status === 401) { const k = tokens.get('onedrive'); if (k) tokens.set('onedrive', { ...k, exp: 0 }); }
    if (!r.ok) {
      let msg;
      try { msg = (await r.json()).error?.message; } catch {}
      throw httpError('OneDrive', r.status, msg);
    }
    return r;
  },

  async list() {
    const out = [];
    let url = `${G}/special/approot/children?$select=id,name,eTag&$top=999`;
    while (url) {
      const j = await (await this.req(url)).json();
      for (const f of j.value || []) if (!f.folder) out.push({ ref: f.id, name: f.name, rev: f.eTag });
      url = j['@odata.nextLink'] || '';
    }
    return out;
  },

  async read(ref) {
    // la descarga va a una dirección temporal sin credenciales (evita problemas de CORS)
    const j = await (await this.req(`${G}/items/${ref}?$select=id,@microsoft.graph.downloadUrl`)).json();
    const r = await fetch(j['@microsoft.graph.downloadUrl']);
    if (!r.ok) throw httpError('OneDrive', r.status);
    return r.blob();
  },

  async write(f, blob, ref) {
    const target = ref ? `${G}/items/${ref}` : `${G}/special/approot:/${encodeURIComponent(f.name)}:`;
    let j;
    if (blob.size <= 4e6) {
      j = await (await this.req(`${target}/content${ref ? '' : '?@microsoft.graph.conflictBehavior=replace'}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: blob,
      })).json();
    } else {
      const s = await (await this.req(`${target}/createUploadSession`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'replace' } }),
      })).json();
      for (let a = 0; a < blob.size; a += CHUNK) {
        const b = Math.min(a + CHUNK, blob.size);
        const r = await fetch(s.uploadUrl, { method: 'PUT', headers: { 'Content-Range': `bytes ${a}-${b - 1}/${blob.size}` }, body: blob.slice(a, b) });
        if (!r.ok) throw httpError('OneDrive', r.status);
        if (b === blob.size) j = await r.json();
      }
    }
    return { ref: j.id, rev: j.eTag };
  },

  async remove(ref) {
    try { await this.req(`${G}/items/${ref}`, { method: 'DELETE' }); } catch (e) { if (e.status !== 404) throw e; }
  },
};
