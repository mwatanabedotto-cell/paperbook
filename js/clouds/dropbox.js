// Conector de Dropbox. La app usa una «carpeta de la aplicación» (Aplicaciones/Paperbook):
// solo puede ver y tocar lo que hay ahí dentro.
import { DROPBOX_APP_KEY } from '../config.js';
import { authorize, redirectUri, tokenRequest, tokens, validToken, httpError } from '../oauth.js';

const API = 'https://api.dropboxapi.com/2';
const CONTENT = 'https://content.dropboxapi.com/2';
const TOKEN_URL = 'https://api.dropboxapi.com/oauth2/token';

// La cabecera Dropbox-API-Arg solo admite ASCII: los acentos van escapados.
const arg = (o) => JSON.stringify(o).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

export default {
  id: 'dropbox',
  label: 'Dropbox',
  where: 'la carpeta «Aplicaciones/Paperbook» de tu Dropbox',

  get key() { return localStorage.getItem('pb.key.dropbox') || DROPBOX_APP_KEY; },
  configured() { return !!this.key; },

  async connect() {
    const { code, verifier } = await authorize('dropbox', 'https://www.dropbox.com/oauth2/authorize', {
      client_id: this.key, token_access_type: 'offline',
    });
    await this.exchange(code, verifier);
  },

  async exchange(code, verifier) {
    const j = await tokenRequest(TOKEN_URL, {
      code, grant_type: 'authorization_code', code_verifier: verifier, client_id: this.key, redirect_uri: redirectUri(),
    });
    tokens.set('dropbox', { access: j.access_token, exp: Date.now() + (j.expires_in || 14400) * 1000, refresh: j.refresh_token });
  },

  token() {
    return validToken('dropbox', (refresh) => tokenRequest(TOKEN_URL, { grant_type: 'refresh_token', refresh_token: refresh, client_id: this.key }));
  },

  disconnect() {
    const t = tokens.get('dropbox');
    if (t?.access) fetch(API + '/auth/token/revoke', { method: 'POST', headers: { Authorization: 'Bearer ' + t.access } }).catch(() => {});
    tokens.clear('dropbox');
  },

  async req(url, opts = {}) {
    const t = await this.token();
    const r = await fetch(url, { ...opts, headers: { ...opts.headers, Authorization: 'Bearer ' + t } });
    if (r.status === 401) { const k = tokens.get('dropbox'); if (k) tokens.set('dropbox', { ...k, exp: 0 }); }
    if (!r.ok) {
      let msg;
      try { const j = await r.json(); msg = j.error_summary; } catch {}
      throw httpError('Dropbox', r.status, msg);
    }
    return r;
  },

  async list() {
    const call = (path, body) => this.req(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
    let r = await call('/files/list_folder', { path: '', limit: 2000 });
    const out = [];
    for (;;) {
      for (const e of r.entries || []) if (e['.tag'] === 'file') out.push({ ref: e.path_lower, name: e.name, rev: e.rev });
      if (!r.has_more) break;
      r = await call('/files/list_folder/continue', { cursor: r.cursor });
    }
    return out;
  },

  async read(ref) {
    return (await this.req(CONTENT + '/files/download', { method: 'POST', headers: { 'Dropbox-API-Arg': arg({ path: ref }) } })).blob();
  },

  async write(f, blob, ref) {
    const r = await (await this.req(CONTENT + '/files/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': arg({ path: ref || '/' + f.name, mode: 'overwrite', mute: true }) },
      body: blob,
    })).json();
    return { ref: r.path_lower, rev: r.rev };
  },

  async remove(ref) {
    try {
      await this.req(API + '/files/delete_v2', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: ref }) });
    } catch (e) { if (e.status !== 409) throw e; } // 409: ya no existe
  },
};
