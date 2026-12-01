// Definiciones sobre el texto: seleccionas un término, le pones una definición, y la vuelves
// a ver cada vez que selecciones ese término (en cualquier documento). Los términos ya definidos
// se marcan con un subrayado punteado; con la herramienta «Seleccionar texto», tocarlos muestra la definición.
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import { store, fold } from './store.js';
import { glossary, termKey } from './glossary.js';
import { el, icon, toast, dialog, askConfirm } from './ui.js';

const isWord = (ch) => !!ch && /[\p{L}\p{N}]/u.test(ch);
const wordsOnly = (t) => t.replace(/[^\p{L}\p{N}]/gu, ' '); // misma longitud: conserva las posiciones
const cleanTerm = (t) => t.replace(/\s+/g, ' ').trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
const MAX_MARKS = 300;

/** Posiciones [inicio, fin) de cada término en un texto ya simplificado. */
function occurrences(t, keys) {
  const out = [];
  for (const k of keys) {
    for (let i = t.indexOf(k); i >= 0 && out.length < MAX_MARKS; i = t.indexOf(k, i + k.length)) {
      if (!isWord(t[i - 1]) && !isWord(t[i + k.length])) out.push([i, i + k.length, k]);
    }
  }
  return out;
}

export class DefLayer {
  constructor(v) {
    this.v = v;
    this.ver = 0;
    this.keys = [];
    this.pdfMarks = new Map(); // página → marcas
    this.webMarks = null;
    this.editing = false;
    this.ac = new AbortController();
    const sig = { signal: this.ac.signal };
    this.$pop = el('div', { class: 'defpop', hidden: true, role: 'dialog', 'aria-label': 'Definición' });
    v.root.append(this.$pop);
    document.addEventListener('selectionchange', () => this.onSel(null), sig);
    document.addEventListener('pointerdown', (e) => this.outside(e), { ...sig, capture: true });
    v.$scroll.addEventListener('scroll', () => { if (!this.editing) this.hide(); }, { ...sig, passive: true });
    v.$stage.addEventListener('click', (e) => this.onClick(e, null), sig);
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !this.$pop.hidden) this.hide(); }, sig);
    this.off = store.on((t) => { if (t === 'glossary') this.refresh(); });
    if (v.frame?.contentDocument) this.hookFrame(v.frame.contentDocument);
    this.refresh();
  }

  destroy() {
    this.ac.abort();
    this.off?.();
    clearTimeout(this.st);
    this.$pop.remove();
  }

  hookFrame(d) {
    const sig = { signal: this.ac.signal };
    d.addEventListener('selectionchange', () => this.onSel(d), sig);
    d.addEventListener('click', (e) => this.onClick(e, d), sig);
    d.addEventListener('pointerdown', (e) => this.outside(e), { ...sig, capture: true });
    d.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.hide(); }, sig);
  }

  // ---------- capa de texto de los PDF (para poder seleccionar) ----------
  async textLayer(p, page, v1) {
    if (p.tl || !p.mounted) return;
    const div = el('div', { class: 'textLayer' });
    p.tl = div;
    p.el.append(div);
    try {
      const c = await this.v.pageText(p.i);
      if (p.tl !== div) return;
      if (c.ocr) return this.ocrLayer(div, c);
      page ||= await this.v.pdf.getPage(p.i + 1);
      v1 ||= page.getViewport({ scale: 1 });
      p.baseW = v1.width;
      p.el.style.setProperty('--scale-factor', this.v.pw / v1.width);
      await new pdfjs.TextLayer({ textContentSource: await page.getTextContent(), container: div, viewport: v1 }).render();
    } catch (e) {
      console.warn('textLayer', e);
    }
  }

  /** Capa de texto invisible a partir del OCR: una palabra por elemento, en su sitio. */
  ocrLayer(div, c) {
    div.classList.add('ocr');
    const ctx = (this.measure ||= document.createElement('canvas').getContext('2d'));
    ctx.font = '100px sans-serif';
    const segs = c.segs;
    const frag = document.createDocumentFragment();
    for (let k = 0; k < segs.length; k++) {
      const s = segs[k], next = segs[k + 1];
      const text = c.str.slice(s.s, s.s + s.n) + ' ';
      // ancho hasta la palabra siguiente de la misma línea, para que la selección no deje huecos
      const sameLine = next && Math.abs(next.y - s.y) < s.h * 0.6 && next.x > s.x;
      const gw = sameLine ? next.x - s.x : s.w;
      const fs = s.h * 0.92;
      const mw = ctx.measureText(text).width / 100 * fs;
      const span = document.createElement('span');
      span.textContent = text;
      span.style.left = s.x * 100 + '%';
      span.style.top = `calc(var(--pw) * ${s.y})`;
      span.style.fontSize = `calc(var(--pw) * ${fs})`;
      span.style.transform = `scaleX(${mw > 0 ? gw / mw : 1})`;
      frag.append(span);
    }
    div.append(frag);
  }

  // ---------- selección ----------
  onSel(frameDoc) {
    clearTimeout(this.st);
    this.st = setTimeout(() => this.checkSel(frameDoc), 450);
  }

  frameRect(r) {
    const fr = this.v.frame.getBoundingClientRect();
    const s = fr.width / this.v.webWidth;
    return { left: fr.left + r.left * s, right: fr.left + r.right * s, top: fr.top + r.top * s, bottom: fr.top + r.bottom * s };
  }

  async checkSel(fd) {
    if (this.v.tool !== 'select' || this.editing) return;
    const sel = (fd || document).getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const text = cleanTerm(sel.toString());
    if (!text || text.length > 120) return;
    if (!fd) {
      const n = sel.anchorNode;
      const node = n?.nodeType === 1 ? n : n?.parentElement;
      if (!node?.closest('.textLayer') || !this.v.$stage.contains(node)) return;
    }
    const r = sel.getRangeAt(0).getBoundingClientRect();
    if (!r.width && !r.height) return;
    this.show(text, fd ? this.frameRect(r) : r);
  }

  outside(e) {
    if (this.$pop.hidden || this.editing || this.$pop.contains(e.target)) return;
    this.hide();
  }

  /** Tocar un término marcado muestra su definición (con «Mover» o con «Seleccionar texto»). */
  async onClick(e, fd) {
    if (this.v.tool !== 'select' && this.v.tool !== 'hand') return;
    const sel = (fd || document).getSelection();
    if (sel && !sel.isCollapsed) return;
    let key, x, y, toClient;
    if (fd) {
      const W = this.v.webWidth;
      key = 0; x = e.clientX / W; y = e.clientY / W;
      toClient = (r) => this.frameRect({ left: r.x * W, right: (r.x + r.w) * W, top: r.y * W, bottom: (r.y + r.h) * W });
    } else {
      const pe = e.target.closest?.('.page');
      if (!pe) return;
      const p = this.v.pages[+pe.dataset.i];
      const pr = pe.getBoundingClientRect();
      key = p.key; x = (e.clientX - pr.left) / pr.width; y = (e.clientY - pr.top) / pr.width + p.offY;
      toClient = (r) => ({ left: pr.left + r.x * pr.width, right: pr.left + (r.x + r.w) * pr.width, top: pr.top + (r.y - p.offY) * pr.width, bottom: pr.top + (r.y + r.h - p.offY) * pr.width });
    }
    const list = this.v.doc.type === 'web' ? await this.webList() : this.pdfMarks.get(key) || [];
    const pad = 0.004;
    for (const m of list) {
      const r = m.rects.find((q) => x >= q.x - pad && x <= q.x + q.w + pad && y >= q.y - pad && y <= q.y + q.h + pad);
      if (r) {
        const entry = await glossary.lookup(m.key);
        if (entry) this.show(entry.term, toClient(r), entry);
        return;
      }
    }
  }

  // ---------- ventanita ----------
  hide() {
    this.editing = false;
    this.$pop.hidden = true;
    this.cur = null;
  }

  async show(text, rect, entry) {
    entry ??= await glossary.lookup(text);
    this.cur = { text, rect, entry };
    this.editing = false;
    this.render();
  }

  render() {
    const { text, entry } = this.cur;
    const $p = this.$pop;
    const term = entry?.term || text;
    const kids = [
      el('div', { class: 'defhead' },
        el('span', { class: 'deficon', html: icon('book') }),
        el('strong', {}, term),
        el('button', { class: 'ib', title: 'Cerrar', 'aria-label': 'Cerrar', html: icon('close'), onclick: () => this.hide() })),
    ];
    if (this.editing) {
      const ta = el('textarea', { id: 'def-text', rows: 4, placeholder: 'Escribe la definición…' });
      ta.value = entry?.def || '';
      const save = async () => {
        const def = ta.value.trim();
        if (!def) { ta.focus(); return; }
        const saved = await glossary.set(term, def);
        if (!saved) return;
        toast(entry ? 'Definición actualizada.' : 'Definición guardada. Aparecerá cada vez que selecciones «' + saved.term + '».');
        this.cur.entry = saved;
        this.editing = false;
        this.render();
      };
      ta.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save();
        if (e.key === 'Escape') { this.editing = false; this.render(); }
      });
      kids.push(ta, el('div', { class: 'row' },
        el('button', { class: 'btn primary', onclick: save }, 'Guardar'),
        el('button', { class: 'btn', onclick: () => { this.editing = false; entry ? this.render() : this.hide(); } }, 'Cancelar')));
      setTimeout(() => ta.focus(), 30);
    } else if (entry) {
      kids.push(el('p', { class: 'deftext' }, entry.def), el('div', { class: 'row' },
        el('button', { class: 'btn', html: icon('edit') + '<span>Editar</span>', onclick: () => { this.editing = true; this.render(); } }),
        el('button', { class: 'btn ghostdanger', html: icon('trash') + '<span>Eliminar</span>', onclick: async () => {
          if (!(await askConfirm('Eliminar definición', `Se eliminará la definición de «${entry.term}» de tu glosario.`))) return;
          await glossary.remove(entry.term);
          this.hide();
        } })));
    } else {
      kids.push(el('p', { class: 'hint' }, 'Todavía no tiene definición.'),
        el('div', { class: 'row' }, el('button', { class: 'btn primary', html: icon('plus') + '<span>Añadir definición</span>', onclick: () => { this.editing = true; this.render(); } })));
    }
    $p.replaceChildren(...kids);
    $p.classList.toggle('editing', this.editing);
    $p.hidden = false;
    this.place();
  }

  place() {
    const $p = this.$pop;
    const r = this.cur.rect;
    const W = innerWidth, H = innerHeight, m = 8;
    const w = $p.offsetWidth, h = $p.offsetHeight;
    let left = Math.max(m, Math.min(r.left, W - w - m));
    let top = r.bottom + m;
    if (this.editing) top = Math.min(top, Math.max(m, H * 0.12)); // deja sitio al teclado
    else if (top + h > H - m) top = Math.max(m, r.top - h - m);
    $p.style.left = left + 'px';
    $p.style.top = top + 'px';
  }

  // ---------- marcas en los términos definidos ----------
  async refresh() {
    this.ver++;
    this.keys = await glossary.keys();
    this.pdfMarks.clear();
    this.webMarks = null;
    for (const p of this.v.pages) if (p.mounted) this.drawMarks(p);
    if (this.cur && !this.editing) {
      const entry = await glossary.lookup(this.cur.entry?.term || this.cur.text);
      this.cur.entry = entry;
      if (!this.$pop.hidden) this.render();
    }
  }

  async pdfList(p) {
    if (this.pdfMarks.has(p.key)) return this.pdfMarks.get(p.key);
    const ver = this.ver;
    const c = await this.v.pageText(p.i);
    const t = wordsOnly(c.t);
    const list = [];
    for (const [a0, b0, key] of occurrences(t, this.keys)) {
      const a = c.map[a0], b = c.map[b0 - 1] + 1;
      const rects = [];
      for (const sg of c.segs) {
        if (sg.s + sg.n <= a || sg.s >= b) continue;
        const f0 = (Math.max(a, sg.s) - sg.s) / sg.n, f1 = (Math.min(b, sg.s + sg.n) - sg.s) / sg.n;
        rects.push({ x: sg.x + sg.w * f0, y: sg.y, w: sg.w * (f1 - f0), h: sg.h });
      }
      if (rects.length) list.push({ key, rects });
    }
    if (ver === this.ver) this.pdfMarks.set(p.key, list);
    return list;
  }

  async webList() {
    if (this.webMarks) return this.webMarks;
    const d = this.v.frame?.contentDocument;
    const list = [];
    if (d?.body && this.keys.length) {
      const W = this.v.webWidth;
      const range = d.createRange();
      const w = d.createTreeWalker(d.body, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n && list.length < MAX_MARKS * 4; n = w.nextNode()) {
        if (/^(STYLE|SCRIPT|NOSCRIPT|TEMPLATE)$/.test(n.parentNode?.nodeName)) continue;
        const f = fold(n.data);
        for (const [a, b, key] of occurrences(wordsOnly(f.t), this.keys)) {
          range.setStart(n, f.map[a]);
          range.setEnd(n, f.map[b - 1] + 1);
          const rects = [...range.getClientRects()].filter((r) => r.width > 0)
            .map((r) => ({ x: r.left / W, y: r.top / W, w: r.width / W, h: r.height / W }));
          if (rects.length) list.push({ key, rects });
        }
      }
    }
    this.webMarks = list;
    return list;
  }

  async drawMarks(p) {
    const ver = this.ver;
    const type = this.v.doc.type;
    if (type !== 'pdf' && type !== 'web') return;
    let list = [];
    if (this.keys.length) {
      try { list = type === 'pdf' ? await this.pdfList(p) : await this.webList(); } catch { return; }
    }
    if (ver !== this.ver || !p.mounted || !p.ink) return;
    for (const h of p.el.querySelectorAll('.defmark')) h.remove();
    const y0 = p.offY, y1 = p.offY + p.aspect;
    for (const m of list) {
      for (const r of m.rects) {
        if (r.y + r.h < y0 || r.y > y1) continue;
        const h = el('div', { class: 'defmark' });
        h.style.left = r.x * 100 + '%';
        h.style.width = r.w * 100 + '%';
        h.style.top = `calc(var(--pw) * ${r.y - p.offY})`;
        h.style.height = `calc(var(--pw) * ${r.h})`;
        p.el.insertBefore(h, p.ink);
      }
    }
  }
}

/** Lista completa del glosario: buscar, añadir, editar y eliminar. */
export function glossaryDialog() {
  return dialog('Glosario', async (dlg, close) => {
    const q = el('input', { type: 'search', id: 'glos-q', placeholder: 'Buscar en el glosario…', autocomplete: 'off' });
    const list = el('div', { class: 'glist' });
    const term = el('input', { type: 'text', id: 'glos-term', placeholder: 'Término, p. ej. Signo de Murphy', autocomplete: 'off' });
    const def = el('textarea', { id: 'glos-def', rows: 3, placeholder: 'Definición' });
    const draw = async () => {
      const k = termKey(q.value);
      const all = (await glossary.all()).filter((e) => !k || termKey(e.term).includes(k) || termKey(e.def).includes(k));
      list.replaceChildren(...(all.length ? all.map((e) => el('div', { class: 'gitem' },
        el('div', { class: 'gtext' }, el('strong', {}, e.term), el('p', {}, e.def)),
        el('div', { class: 'gbtns' },
          el('button', { class: 'ib', title: 'Editar', 'aria-label': 'Editar ' + e.term, html: icon('edit'), onclick: () => { term.value = e.term; def.value = e.def; def.focus(); } }),
          el('button', { class: 'ib', title: 'Eliminar', 'aria-label': 'Eliminar ' + e.term, html: icon('trash'), onclick: async () => {
            if (await askConfirm('Eliminar definición', `Se eliminará la definición de «${e.term}».`)) { await glossary.remove(e.term); draw(); }
          } })))) : [el('p', { class: 'hint' }, q.value ? 'Nada coincide.' : 'Aún no hay definiciones. Usa la herramienta «Seleccionar texto» en un documento, selecciona un término y pulsa «Añadir definición», o escríbelo abajo.')]));
    };
    q.addEventListener('input', draw);
    const off = store.on((t) => { if (t === 'glossary') draw(); });
    dlg.addEventListener('close', off);
    dlg.append(q, list,
      el('form', {
        class: 'gform',
        onsubmit: async (e) => {
          e.preventDefault();
          if (!term.value.trim() || !def.value.trim()) return;
          await glossary.set(term.value, def.value);
          term.value = ''; def.value = '';
          draw();
        },
      }, el('h3', {}, 'Añadir o cambiar una definición'), term, def,
        el('div', { class: 'row' }, el('button', { type: 'submit', class: 'btn primary' }, 'Guardar'))),
      el('div', { class: 'row end' }, el('button', { class: 'btn', onclick: () => close(null) }, 'Cerrar')));
    await draw();
  });
}
