// Inicio de sesión con servicios en la nube (OAuth 2 con código + PKCE, sin servidor propio).
// En el navegador la página va al servicio y vuelve; en la app de escritorio se abre una ventana.
import { PUBLIC_URL } from './config.js';

export class AuthError extends Error {}

const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const write = (k, v) => (v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)));

/** Credenciales guardadas por servicio: { access, exp, refresh } */
export const tokens = {
  get: (p) => read('pb.tok.' + p),
  set: (p, t) => write('pb.tok.' + p, t),
  clear: (p) => write('pb.tok.' + p, null),
};

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  return { verifier, challenge };
}

/** Dirección a la que vuelve el servicio tras iniciar sesión (debe estar registrada en él). */
export function redirectUri() {
  if (window.paperbookNative || !/^https?:$/.test(location.protocol)) return PUBLIC_URL;
  return location.origin + location.pathname.replace(/index\.html$/, '');
}

/**
 * Pide al servicio un código de autorización. En el navegador la página se va y vuelve
 * (el resultado lo recoge takeRedirect al arrancar); en escritorio devuelve { code, verifier }.
 */
export async function authorize(prov, authUrl, params) {
  const { verifier, challenge } = await pkce();
  const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const u = new URL(authUrl);
  u.search = new URLSearchParams({
    ...params, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state, redirect_uri: redirectUri(),
  }).toString();
  const native = window.paperbookNative;
  if (native?.oauthWindow) {
    let back;
    try { back = new URL(await native.oauthWindow({ url: u.href, redirect: redirectUri() })); } catch (e) {
      throw new AuthError(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') || 'Inicio de sesión cancelado.');
    }
    if (back.searchParams.get('state') !== state) throw new AuthError('Respuesta no válida del servicio.');
    const err = back.searchParams.get('error');
    if (err) throw new AuthError(back.searchParams.get('error_description') || err);
    return { code: back.searchParams.get('code'), verifier };
  }
  write('pb.oauth', { prov, state, verifier, at: Date.now() });
  location.assign(u.href);
  return new Promise(() => {}); // la página se va al servicio
}

/** Al arrancar: ¿se vuelve de iniciar sesión? → { prov, code, verifier } | { prov, error } | null */
export function takeRedirect() {
  const sp = new URLSearchParams(location.search);
  const state = sp.get('state');
  if (!state || !(sp.has('code') || sp.has('error'))) return null;
  const pending = read('pb.oauth');
  history.replaceState(null, '', location.pathname + location.hash);
  write('pb.oauth', null);
  if (!pending || pending.state !== state) return null;
  if (sp.get('error')) return { prov: pending.prov, error: sp.get('error_description') || sp.get('error') };
  return { prov: pending.prov, code: sp.get('code'), verifier: pending.verifier };
}

/** Petición al punto de canje de credenciales (formulario). */
export async function tokenRequest(url, params) {
  let r;
  try {
    r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
  } catch {
    throw new Error('Sin conexión con el servicio.');
  }
  let j = {};
  try { j = await r.json(); } catch {}
  if (!r.ok) {
    const msg = j.error_description || j.error_summary || j.error || `Error ${r.status}`;
    throw (r.status === 400 || r.status === 401 ? new AuthError(msg) : new Error(msg));
  }
  return j;
}

/** Credencial vigente: la guardada, o una nueva a partir de la de renovación. */
export async function validToken(prov, refresh) {
  const t = tokens.get(prov);
  if (t?.access && t.exp > Date.now() + 60_000) return t.access;
  if (!t?.refresh || !refresh) throw new AuthError('Vuelve a conectar la nube.');
  const j = await refresh(t.refresh);
  const next = { access: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000, refresh: j.refresh_token || t.refresh };
  tokens.set(prov, next);
  return next.access;
}

/** Error de un servicio con su código HTTP. */
export function httpError(service, status, msg) {
  const e = status === 401 ? new AuthError(`La sesión de ${service} caducó.`) : new Error(msg || `${service} respondió ${status}`);
  e.status = status;
  return e;
}
