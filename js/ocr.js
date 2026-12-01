// Reconocimiento de texto (OCR) para PDF escaneados, en el propio dispositivo (Tesseract).
// Cada página reconocida se guarda con la posición de cada palabra, para poder
// seleccionarla, buscarla, escucharla y marcar términos del glosario como en un PDF normal.
import { store } from './store.js';

const base = (p) => new URL('../vendor/tesseract/' + p, import.meta.url).href;

export const OCR_LANGS = [
  ['spa', 'Español'],
  ['por', 'Português'],
  ['eng', 'English'],
  ['spa+por', 'Español + Português (más lento)'],
  ['spa+eng', 'Español + English (más lento)'],
];

export function defaultLang() {
  try { const l = localStorage.getItem('pb.ocrLang'); if (OCR_LANGS.some(([k]) => k === l)) return l; } catch {}
  return /^pt/i.test(navigator.language) ? 'por' : 'spa';
}
export function rememberLang(l) { try { localStorage.setItem('pb.ocrLang', l); } catch {} }

let libP = null;
function lib() {
  return (libP ??= new Promise((res, rej) => {
    if (window.Tesseract) return res(window.Tesseract);
    const s = document.createElement('script');
    s.src = base('tesseract.min.js');
    s.onload = () => res(window.Tesseract);
    s.onerror = () => { libP = null; rej(new Error('No se pudo cargar el reconocedor de texto.')); };
    document.head.append(s);
  }));
}

let worker = null, workerLang = '', logFn = null;

async function getWorker(lang) {
  if (worker && workerLang === lang) return worker;
  await stopWorker();
  const T = await lib();
  worker = await T.createWorker(lang.split('+'), 1, {
    workerPath: base('worker.min.js'),
    corePath: base('core'),
    langPath: base('lang'),
    workerBlobURL: false,
    cacheMethod: 'none',
    gzip: true,
    logger: (m) => logFn?.(m),
  });
  workerLang = lang;
  return worker;
}

export async function stopWorker() {
  const w = worker;
  worker = null;
  workerLang = '';
  if (w) { try { await w.terminate(); } catch {} }
}

/** Página con poco o ningún texto propio: candidata a reconocer. */
export const needsOcr = (pdfChars) => pdfChars < 20;

/**
 * Reconoce una página de un PDF. onStatus(texto) informa de la carga inicial.
 * Devuelve { v, lang, words: [[x, y, w, h, texto, línea, párrafo]], conf } en coordenadas
 * relativas al ancho de la página.
 */
export async function recognizePage(pdf, i, lang, onStatus) {
  logFn = (m) => {
    if (/loading|initializ/i.test(m.status || '')) onStatus?.('Preparando el reconocedor…');
  };
  const w = await getWorker(lang);
  const page = await pdf.getPage(i + 1);
  const v1 = page.getViewport({ scale: 1 });
  const W = 1700;
  const scale = W / v1.width;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = Math.round(v1.height * scale);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: page.getViewport({ scale }) }).promise;
  const { data } = await w.recognize(c, {}, { blocks: true, text: false });
  c.width = c.height = 0;
  const words = [];
  let line = 0, par = 0;
  for (const b of data.blocks || []) {
    for (const p of b.paragraphs || []) {
      par++;
      for (const l of p.lines || []) {
        line++;
        for (const wd of l.words || []) {
          const t = (wd.text || '').trim();
          if (!t || (wd.confidence < 25 && !/[\p{L}\p{N}]{2}/u.test(t))) continue;
          const { x0, y0, x1, y1 } = wd.bbox;
          words.push([x0 / W, y0 / W, (x1 - x0) / W, (y1 - y0) / W, t, line, par]);
        }
      }
    }
  }
  return { v: 1, lang, words, conf: Math.round(data.confidence || 0), at: Date.now() };
}

/** Texto y segmentos (como los de un PDF normal) a partir de las palabras reconocidas. */
export function ocrText(o) {
  let str = '';
  const segs = [];
  let prev = null;
  for (const [x, y, w, h, t, line, par] of o.words) {
    if (prev) str += prev.par !== par ? '\n' : ' ';
    segs.push({ s: str.length, n: t.length, x, y, w, h, word: true });
    str += t;
    prev = { line, par };
  }
  return { str, segs };
}
