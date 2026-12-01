// Configuración incorporada en la app (la rellena quien publica Paperbook).
// Ninguno de estos valores es secreto: pueden estar en un repositorio público.
// Con ellos, cada persona solo pulsa «Conectar» y elige su cuenta. Cómo obtenerlos: README, «Nube».

/** Dirección pública de la app (donde vuelve el inicio de sesión de Dropbox y OneDrive). */
export const PUBLIC_URL = 'https://mwatanabedotto-cell.github.io/paperbook/';

/** Google Drive: ID de cliente OAuth de tipo «Aplicación web». */
export const GOOGLE_CLIENT_ID = '';

/** Google Drive en la app de escritorio: ID de cliente y secreto de tipo «App de escritorio». */
export const GOOGLE_DESKTOP_CLIENT_ID = '';
export const GOOGLE_DESKTOP_CLIENT_SECRET = '';

/** Dropbox: «App key» de una app con acceso «App folder». */
export const DROPBOX_APP_KEY = '';

/** Microsoft OneDrive: «ID de aplicación (cliente)» registrado como aplicación de página única (SPA). */
export const ONEDRIVE_CLIENT_ID = '';
