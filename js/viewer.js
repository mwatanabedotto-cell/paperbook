// Visor de documentos con capa de tinta (PDF, imagen, página web guardada y lienzo en blanco).
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import { store, newId, fold, foldText } from './store.js';
import { drawStroke, hit, bounds } from './ink.js';
import { icon, el, toast, menu, askText, askConfirm } from './ui.js';
import { Reader, ttsSupported } from './tts.js';
import { DefLayer, glossaryDialog } from './defs.js';
import { OcrBar } from './ocrbar.js';
import { Bookmarks } from './bookmarks.js';
import { needsOcr, ocrText } from './ocr.js';

const vend = (p) => new URL('../vendor/pdfjs/' + p, import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = vend('pdf.worker.min.mjs');

export async function loadPdf(blob) {
  return pdfjs.getDocument({
    data: await blob.arrayBuffer(),
    cMapUrl: vend('cmaps/'), cMapPacked: true,
    standardFontDataUrl: vend('standard_fonts/'),
  }).promise;
}

/** Miniatura (data URL) para la biblioteca. */
export async function makeThumb(type, blob) {
  try {
    const c = document.createElement('canvas');
    const TW = 320;
    if (type === 'pdf') {
      const pdf = await loadPdf(blob);
      const page = await pdf.getPage(1);
      const v1 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: TW / v1.width });
      c.width = TW; c.height = Math.min(Math.round(vp.height), TW * 1.5);
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      pdf.destroy();
    } else if (type === 'image') {
      const bmp = await createImageBitmap(blob);
      c.width = TW; c.height = Math.min(Math.round((TW * bmp.height) / bmp.width), TW * 1.5);
      c.getContext('2d').drawImage(bmp, 0, 0, TW, (TW * bmp.height) / bmp.width);
    } else return null;
    return c.toDataURL('image/jpeg', 0.72);
  } catch {
    return null;
  }
}

const TOOLS = [
  ['hand', 'Mover / desplazar'], ['select', 'Seleccionar texto y ver definiciones'], ['pen', 'Bolígrafo'], ['hl', 'Resaltador'], ['eraser', 'Borrador'],
  ['line', 'Línea'], ['arrow', 'Flecha'], ['rect', 'Rectángulo'], ['ellipse', 'Elipse'], ['text', 'Texto'],
];
const COLORS = ['#1b1b1f', '#d92d20', '#1f6feb', '#1a7f37', '#f08c00', '#8250df', '#ffd400', '#ff5fa2'];
const PAPERS = [['blank', 'Liso'], ['lines', 'Rayado'], ['grid', 'Cuadrícula'], ['dots', 'Puntos']];
const MAX_AREA = 12e6; // píxeles máximos por lienzo (límite seguro en tabletas)
const WEB_W = 860;     // ancho fijo de maquetación de páginas web (mantiene alineadas las anotaciones)
const WEB_TILE = 1.25; // alto de cada tramo de tinta, relativo al ancho
const A4 = 1.4142;
const ERASE_R = 0.012;

const loadPrefs = () => {
  try { return JSON.parse(localStorage.getItem('pb.ink')) || {}; } catch { return {}; }
};

export class Viewer {
  constructor(root, doc, onClose, opts = {}) {
    this.opts = opts;
    this.matches = [];
    this.mi = -1;
    this.findTok = 0;
    this.textCache = new Map();
    this.root = root;
    this.doc = doc;
    this.onClose = onClose;
    this.pages = [];
    this.zoom = 1;
    this.undo = [];
    this.redo = [];
    this.touches = new Map();
    this.ac = new AbortController();
    const p = loadPrefs();
    this.tool = p.tool || 'pen';
    this.finger = p.finger ?? true;
    this.sets = { pen: { c: COLORS[0], w: 3 }, hl: { c: COLORS[6], w: 5 }, ...p.sets };
  }

  get set() { return this.sets[this.tool === 'hl' ? 'hl' : 'pen']; }

  savePrefs() {
    localStorage.setItem('pb.ink', JSON.stringify({ tool: this.tool, finger: this.finger, sets: this.sets }));
  }

  // ---------- construcción ----------
  async init() {
    const { doc, root } = this;
    const sig = { signal: this.ac.signal };
    root.innerHTML = '';
    const b = (ic, title, fn, cls = '') =>
      el('button', { class: 'ib ' + cls, title, 'aria-label': title, html: icon(ic), onclick: fn });

    this.$title = el('div', { class: 'vtitle' }, doc.title);
    this.$people = el('button', { class: 'people', hidden: true, onclick: () => this.opts.onShare?.(doc) });
    this.$page = el('button', { class: 'chip', title: 'Ir a la página…', onclick: () => this.askPage() }, '');
    this.$zoom = el('button', { class: 'chip zoomctl', title: 'Ajustar al ancho', onclick: () => this.setZoom(1) }, '100%');
    this.$undo = b('undo', 'Deshacer', () => this.doUndo());
    this.$redo = b('redo', 'Rehacer', () => this.doRedo());
    this.bm = new Bookmarks(this);
    this.$bmBtn = b('bookmark', 'Marcadores', () => this.bm.open());
    this.$ttsBtn = ttsSupported ? b('speaker', 'Leer en voz alta', () => this.toggleTts()) : null;
    this.webWidth = WEB_W;
    const bar = el('header', { class: 'vbar' },
      b('back', 'Volver a la biblioteca', () => this.close()),
      this.$title, this.$people, this.$page,
      this.$bmBtn,
      this.$ttsBtn,
      b('search', 'Buscar en el documento (Ctrl+F)', () => this.toggleFind(this.$find.hidden)),
      b('minus', 'Alejar', () => this.setZoom(this.zoom / 1.2), 'zoomctl'),
      this.$zoom,
      b('plus', 'Acercar', () => this.setZoom(this.zoom * 1.2), 'zoomctl'),
      this.$undo, this.$redo,
      b('more', 'Más opciones', (e) => this.moreMenu(e.currentTarget)));

    this.$tools = el('div', { class: 'tools', role: 'toolbar', 'aria-label': 'Herramientas de dibujo' });
    for (const [id, label] of TOOLS) {
      this.$tools.append(el('button', {
        class: 'ib tool', 'data-tool': id, title: label, 'aria-label': label, html: icon(id),
        onclick: () => this.setTool(id),
      }));
    }
    this.$tools.append(el('span', { class: 'sep' }));
    for (const c of COLORS) {
      this.$tools.append(el('button', {
        class: 'sw', 'data-c': c, style: `--c:${c}`, title: 'Color', 'aria-label': 'Color ' + c,
        onclick: () => this.setColor(c),
      }));
    }
    this.$custom = el('input', {
      type: 'color', class: 'sw custom', title: 'Color personalizado', 'aria-label': 'Color personalizado',
      oninput: (e) => this.setColor(e.target.value),
    });
    this.$width = el('input', {
      type: 'range', min: 1, max: 12, step: 1, class: 'wd', title: 'Grosor', 'aria-label': 'Grosor',
      oninput: (e) => { this.set.w = +e.target.value; this.savePrefs(); },
    });
    this.$tools.append(this.$custom, el('span', { class: 'sep' }), this.$width);

    this.$q = el('input', {
      type: 'search', placeholder: 'Buscar en el documento…', 'aria-label': 'Buscar en el documento', enterkeyhint: 'search',
      oninput: () => { clearTimeout(this.ft); this.ft = setTimeout(() => this.runFind(this.$q.value), 250); },
      onkeydown: (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); this.stepFind(e.shiftKey ? -1 : 1); }
        if (e.key === 'Escape') this.toggleFind(false);
      },
    });
    this.$count = el('span', { class: 'fcount', 'aria-live': 'polite' }, '');
    this.$find = el('div', { class: 'findbar', hidden: true, role: 'search' },
      el('span', { class: 'ficon', html: icon('search') }), this.$q, this.$count,
      b('up', 'Resultado anterior', () => this.stepFind(-1)),
      b('down', 'Resultado siguiente', () => this.stepFind(1)),
      b('close', 'Cerrar búsqueda', () => this.toggleFind(false)));

    this.$sheet = el('div', { class: 'sheet ' + doc.type });
    this.$stage = el('div', { class: 'stage' }, this.$sheet);
    this.$scroll = el('div', { class: 'scroller' }, this.$stage);
    this.reader = new Reader(this);
    root.append(bar, this.$find, this.reader.$bar, this.$tools, this.$scroll);

    this.io = new IntersectionObserver((ents) => {
      for (const e of ents) {
        const p = this.pages[+e.target.dataset.i];
        if (!p) continue;
        if (e.isIntersecting) this.mount(p); else this.unmount(p);
      }
    }, { root: this.$scroll, rootMargin: '120% 0px' });

    this.ann = await store.holdAnn(doc.id);
    this.remoteLive = new Map(); // persona → trazo que está dibujando ahora
    this.offStore = store.on((type, d) => {
      if (type === 'ann' && d.id === doc.id) {
        this.ann = d.ann;
        const k = this.cur?.s ? this.cur.p.key : null;
        for (const p of this.pages) if (p.mounted && p.key !== k) this.redraw(p);
        if (k != null) this.rebase(k);
        this.bm?.refresh();
      } else if (type === 'remoteLive') {
        const old = this.remoteLive.get(d.from);
        if (d.s && d.id === doc.id) this.remoteLive.set(d.from, { key: d.key, s: d.s });
        else this.remoteLive.delete(d.from);
        for (const key of new Set([old?.key, d.id === doc.id ? d.key : undefined])) if (key != null) this.redrawKey(key);
      } else if (type === 'presence') {
        this.renderPeople();
      }
    });

    await this.loadContent();
    this.defs = new DefLayer(this);
    if (doc.type === 'pdf') {
      this.ocr = new OcrBar(this);
      root.insertBefore(this.ocr.$bar, this.$tools);
      setTimeout(() => this.ocr?.detect(), 300);
    }
    this.layout();
    this.refreshTools();
    this.updateUndo();

    const st = this.$stage;
    st.addEventListener('pointerdown', (e) => this.onDown(e), sig);
    st.addEventListener('pointermove', (e) => this.onMove(e), sig);
    st.addEventListener('pointerup', (e) => this.onUp(e), sig);
    st.addEventListener('pointercancel', (e) => this.onUp(e, true), sig);
    st.addEventListener('contextmenu', (e) => { if (this.tool !== 'hand' && this.tool !== 'select') e.preventDefault(); }, sig);
    this.$scroll.addEventListener('scroll', () => this.onScroll(), { ...sig, passive: true });
    this.$scroll.addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = this.$scroll.getBoundingClientRect();
      this.setZoom(this.zoom * Math.exp(-e.deltaY / 300), e.clientX - r.left, e.clientY - r.top);
    }, { ...sig, passive: false });
    window.addEventListener('keydown', (e) => this.onKey(e), sig);
    this.ro = new ResizeObserver(() => this.layout());
    this.ro.observe(this.$scroll);

    // volver a la última posición de lectura
    const lp = doc.lastPos;
    if (lp && this.pages[lp.i]) {
      const pe = this.pages[lp.i].el;
      this.$scroll.scrollTop = pe.offsetTop + (lp.f || 0) * pe.offsetHeight - 8;
    }
    this.onScroll();
    if (this.opts.q) this.toggleFind(true, this.opts.q);
    store.emit('view', { id: doc.id });
    this.renderPeople();
    return this;
  }

  async loadContent() {
    const { doc } = this;
    const blob = doc.type === 'canvas' ? null : await store.getBlob(doc.id);
    if (doc.type !== 'canvas' && !blob) throw new Error('El contenido aún no se ha descargado de Drive.');

    if (doc.type === 'pdf') {
      this.pdf = await loadPdf(blob);
      const v = (await this.pdf.getPage(1)).getViewport({ scale: 1 });
      const aspect = v.height / v.width;
      this.buildPages(Array.from({ length: this.pdf.numPages }, (_, i) => ({ key: i, offY: 0, aspect })));
    } else if (doc.type === 'image') {
      this.url = URL.createObjectURL(blob);
      this.img = new Image();
      this.img.src = this.url;
      await this.img.decode();
      this.buildPages([{ key: 0, offY: 0, aspect: this.img.naturalHeight / this.img.naturalWidth }]);
    } else if (doc.type === 'canvas') {
      this.buildCanvasPages();
      this.$stage.append(el('button', {
        class: 'btn addpage', html: icon('plus') + '<span>Añadir página</span>',
        onclick: () => {
          doc.pages = (doc.pages || 1) + 1;
          store.saveDoc(doc);
          this.buildCanvasPages();
          this.pages.at(-1).el.scrollIntoView({ behavior: 'smooth' });
        },
      }));
    } else if (doc.type === 'web') {
      const html = await blob.text();
      // Sin "allow-scripts": el HTML guardado nunca ejecuta código.
      this.frame = el('iframe', { sandbox: 'allow-same-origin', title: doc.title, tabindex: '-1' });
      this.frame.style.height = '200px';
      this.$bg = el('div', { class: 'webbg' }, this.frame);
      this.$bg.style.width = WEB_W + 'px';
      this.$sheet.append(this.$bg);
      this.webH = 0;
      this.setWebHeight(WEB_W * WEB_TILE);
      await new Promise((res) => {
        this.frame.addEventListener('load', res, { once: true });
        this.frame.srcdoc = html;
        setTimeout(res, 4000);
      });
      const d = this.frame.contentDocument;
      const measure = () => {
        if (!d?.documentElement) return;
        this.setWebHeight(Math.max(d.documentElement.scrollHeight, d.body?.scrollHeight || 0));
      };
      measure();
      if (d?.documentElement) {
        this.wro = new ResizeObserver(measure);
        this.wro.observe(d.documentElement);
        if (d.body) this.wro.observe(d.body);
      }
    }
  }

  setWebHeight(h) {
    if (h <= this.webH) return; // solo crece (imágenes que terminan de cargar)
    this.webH = h;
    this.frame.style.height = h + 'px';
    const total = h / WEB_W;
    const specs = [];
    for (let y = 0; y < total - 1e-6; y += WEB_TILE) {
      specs.push({ key: 0, offY: y, aspect: Math.min(WEB_TILE, total - y) });
    }
    this.buildPages(specs);
  }

  buildCanvasPages() {
    const n = Math.max(1, this.doc.pages || 1);
    this.buildPages(Array.from({ length: n }, (_, i) => ({ key: i, offY: 0, aspect: A4 })));
  }

  buildPages(specs) {
    for (const p of this.pages) { this.io.unobserve(p.el); this.unmount(p); p.el.remove(); }
    this.pages = specs.map((s, i) => {
      const pe = el('div', { class: 'page', 'data-i': i });
      pe.style.aspectRatio = `1 / ${s.aspect}`;
      if (this.doc.type === 'canvas') pe.dataset.paper = this.doc.paper || 'blank';
      this.$sheet.append(pe);
      this.io.observe(pe);
      return { ...s, i, el: pe, mounted: false, gen: 0 };
    });
    this.onScroll();
  }

  // ---------- maquetación y renderizado ----------
  layout() {
    const cw = this.$scroll.clientWidth;
    if (!cw) return;
    this.pw = Math.round(Math.max(120, Math.min(cw - 16, 1000) * this.zoom));
    this.$stage.style.setProperty('--pw', this.pw + 'px');
    if (this.$bg) this.$bg.style.transform = `scale(${this.pw / WEB_W})`;
    for (const p of this.pages) if (p.baseW) p.el.style.setProperty('--scale-factor', this.pw / p.baseW);
    this.$zoom.textContent = Math.round(this.zoom * 100) + '%';
    clearTimeout(this.rt);
    this.rt = setTimeout(() => { for (const p of this.pages) if (p.mounted) this.render(p); }, 140);
  }

  setZoom(z, cx, cy) {
    z = Math.max(0.4, Math.min(5, z));
    if (Math.abs(z - 1) < 0.04) z = 1;
    const s = this.$scroll;
    cx ??= s.clientWidth / 2;
    cy ??= s.clientHeight / 2;
    const fx = (s.scrollLeft + cx) / s.scrollWidth;
    const fy = (s.scrollTop + cy) / s.scrollHeight;
    this.zoom = z;
    this.layout();
    s.scrollLeft = fx * s.scrollWidth - cx;
    s.scrollTop = fy * s.scrollHeight - cy;
  }

  sizeCanvas(c, p) {
    const w = this.pw, h = this.pw * p.aspect;
    const k = Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_AREA / (w * h)));
    c.width = Math.max(1, Math.round(w * k));
    c.height = Math.max(1, Math.round(h * k));
  }

  mount(p) {
    if (p.mounted) return;
    p.mounted = true;
    if (this.doc.type === 'image') p.el.append(el('img', { class: 'bg', src: this.url, alt: '', draggable: 'false' }));
    p.ink = el('canvas', { class: 'ink' });
    p.el.append(p.ink);
    this.drawHits(p);
    this.drawTts(p);
    this.defs?.drawMarks(p);
    this.bm?.drawRibbons(p);
    this.render(p);
  }

  unmount(p) {
    if (!p.mounted || this.cur?.p === p) return;
    if (this.textEdit?.p === p) this.commitText();
    p.mounted = false;
    p.gen++;
    p.task?.cancel();
    p.task = p.ink = p.bg = p.base = p.tl = null;
    p.el.replaceChildren();
  }

  async render(p) {
    const gen = ++p.gen;
    if (p.ink) { this.sizeCanvas(p.ink, p); this.redraw(p); }
    if (this.doc.type !== 'pdf') return;
    try {
      const page = await this.pdf.getPage(p.i + 1);
      if (gen !== p.gen || !p.mounted) return;
      const v1 = page.getViewport({ scale: 1 });
      const aspect = v1.height / v1.width;
      if (Math.abs(aspect - p.aspect) > 0.001) {
        p.aspect = aspect;
        p.el.style.aspectRatio = `1 / ${aspect}`;
        this.sizeCanvas(p.ink, p);
        this.redraw(p);
      }
      const c = el('canvas', { class: 'bg' });
      this.sizeCanvas(c, p);
      p.task?.cancel();
      p.task = page.render({ canvasContext: c.getContext('2d'), viewport: page.getViewport({ scale: c.width / v1.width }) });
      await p.task.promise;
      if (gen !== p.gen || !p.mounted) return;
      p.bg?.remove();
      p.bg = c;
      p.el.prepend(c);
      this.defs?.textLayer(p, page, v1);
    } catch (e) {
      if (e?.name !== 'RenderingCancelledException') console.warn(e);
    }
  }

  strokesOf(p) { return this.ann.strokes[p.key] || []; }

  redraw(p, live) {
    if (!p.ink) return;
    if (!live && this.cur?.s && this.cur.p === p && p.base) live = this.cur.s;
    const ctx = p.ink.getContext('2d');
    const W = p.ink.width;
    ctx.clearRect(0, 0, W, p.ink.height);
    if (live && p.base) {
      ctx.drawImage(p.base, 0, 0);
    } else {
      const y0 = p.offY, y1 = p.offY + p.aspect;
      for (const s of this.strokesOf(p)) {
        if (p.offY || this.doc.type === 'web') {
          const b = bounds(s);
          if (b[3] < y0 || b[1] > y1) continue;
        }
        drawStroke(ctx, s, W, p.offY);
      }
    }
    for (const r of this.remoteLive?.values() || []) if (r.key === p.key) drawStroke(ctx, r.s, W, p.offY);
    if (live) drawStroke(ctx, live, W, p.offY);
  }

  /** Rehace la imagen de fondo del trazo en curso (llegaron trazos de otra persona mientras dibujas). */
  rebase(key) {
    const live = this.cur?.s;
    for (const s of this.surfaces(key)) {
      s.base = null;
      const keepCur = this.cur;
      this.cur = null;
      this.redraw(s);
      this.cur = keepCur;
      s.base = el('canvas');
      s.base.width = s.ink.width; s.base.height = s.ink.height;
      s.base.getContext('2d').drawImage(s.ink, 0, 0);
      this.redraw(s, live);
    }
  }

  emitOps(add, del) {
    if (add.length || del.length) store.emit('ops', { id: this.doc.id, add, del });
  }

  renderPeople() {
    const info = this.opts.presence?.(this.doc.id);
    const $p = this.$people;
    if (!$p) return;
    if (!info) { $p.hidden = true; return; }
    const people = info.people.filter((x) => x.online);
    $p.hidden = false;
    $p.replaceChildren(...(people.length ? people.map((x) => el('span', {
      class: 'av' + (x.here ? ' here' : ''), style: `--h:${x.hue}`, title: x.name + (x.here ? ' (en este documento)' : ' (en línea)'),
    }, (x.name || '?').trim().slice(0, 1).toUpperCase())) : [el('span', { class: 'av off', html: icon('users') })]));
    const here = people.filter((x) => x.here).map((x) => x.name || 'Alguien');
    $p.title = (here.length ? `En este documento: ${here.join(', ')}. ` : people.length ? 'En línea: ' + people.map((x) => x.name).join(', ') + '. ' : 'Nadie más en línea. ') + 'Compartido en «' + info.space.name + '».';
    $p.setAttribute('aria-label', $p.title);
  }

  surfaces(key) { return this.pages.filter((p) => p.mounted && p.key === key); }
  redrawKey(key, live) { for (const p of this.surfaces(key)) this.redraw(p, live); }
  redrawAll() { for (const p of this.pages) if (p.mounted) this.redraw(p); }

  // ---------- entrada ----------
  point(e, c) {
    const pr = e.pointerType === 'pen' && e.pressure > 0 ? Math.round(e.pressure * 100) / 100 : undefined;
    const x = (e.clientX - c.rect.left) / c.rect.width;
    const y = (e.clientY - c.rect.top) / c.rect.width + c.p.offY;
    const r = (n) => Math.round(n * 1e5) / 1e5;
    return pr == null ? [r(x), r(y)] : [r(x), r(y), pr];
  }

  onDown(e) {
    if (e.target.closest('textarea') || this.tool === 'hand' || this.tool === 'select') return;
    if (e.pointerType === 'touch') {
      const drawingWithFinger = this.cur?.type === 'touch';
      if (drawingWithFinger) { // segundo dedo: pasar a mover / zoom
        const c = this.cur;
        this.cancelStroke();
        this.touches.set(c.id, { x: c.x, y: c.y });
      }
      if (!this.finger || drawingWithFinger || this.touches.size || this.cur) return this.touchDown(e);
    } else if (e.pointerType === 'pen' && this.finger && !this.penSeen) {
      this.penSeen = true;
      this.finger = false; // lápiz detectado: el dedo pasa a desplazar
      this.savePrefs();
      toast('Lápiz detectado: el dedo ahora desplaza y el lápiz dibuja.');
    }
    const pe = e.target.closest('.page');
    if (!pe || this.cur || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    this.commitText();
    const p = this.pages[+pe.dataset.i];
    try { this.$stage.setPointerCapture(e.pointerId); } catch {}
    const c = (this.cur = { id: e.pointerId, type: e.pointerType, p, rect: pe.getBoundingClientRect(), t: this.tool, x: e.clientX, y: e.clientY });
    const pt = this.point(e, c);
    if (c.t === 'eraser') { c.gone = []; this.eraseAt(c, pt); return; }
    if (c.t === 'text') { c.pt = pt; return; }
    const hl = c.t === 'hl';
    c.s = { id: newId(), t: c.t, c: this.set.c, w: (this.set.w / 1000) * (hl ? 4 : 1), p: [pt] };
    if (c.t !== 'pen' && c.t !== 'hl') c.s.p.push(pt.slice(0, 2));
    for (const s of this.surfaces(p.key)) {
      s.base = el('canvas');
      s.base.width = s.ink.width; s.base.height = s.ink.height;
      s.base.getContext('2d').drawImage(s.ink, 0, 0);
    }
    this.redrawKey(p.key, c.s);
  }

  onMove(e) {
    if (this.touches.has(e.pointerId)) return this.touchMove(e);
    const c = this.cur;
    if (!c || c.id !== e.pointerId) return;
    c.x = e.clientX; c.y = e.clientY;
    if (c.t === 'text') return;
    const evs = c.t === 'pen' || c.t === 'hl' ? (e.getCoalescedEvents?.() || [e]) : [e];
    for (const ev of evs.length ? evs : [e]) {
      const pt = this.point(ev, c);
      if (c.t === 'eraser') { this.eraseAt(c, pt); continue; }
      const P = c.s.p;
      if (c.t === 'pen' || c.t === 'hl') {
        const l = P[P.length - 1];
        if (Math.hypot(pt[0] - l[0], pt[1] - l[1]) > 0.0007) P.push(pt);
      } else {
        P[1] = pt.slice(0, 2);
      }
    }
    if (c.s && !c.raf) {
      c.raf = requestAnimationFrame(() => { c.raf = 0; if (this.cur === c) this.redrawKey(c.p.key, c.s); });
    }
    if (c.s && this.doc.space && Date.now() - (c.lt || 0) > 70) {
      c.lt = Date.now();
      store.emit('live', { id: this.doc.id, key: c.p.key, s: c.s });
    }
  }

  onUp(e, cancelled) {
    if (this.touches.has(e.pointerId)) { this.touches.delete(e.pointerId); return; }
    const c = this.cur;
    if (!c || c.id !== e.pointerId) return;
    this.cur = null;
    cancelAnimationFrame(c.raf);
    for (const s of this.surfaces(c.p.key)) s.base = null;
    if (c.lt) store.emit('live', { id: this.doc.id, key: c.p.key, s: null });
    if (c.t === 'text') { if (!cancelled) this.openText(c.p, c.pt); return; }
    if (c.t === 'eraser') {
      if (c.gone.length) {
        this.undo.push({ add: c.gone, del: [] }); this.redo = []; this.changed();
        this.emitOps([], c.gone.map((g) => g.s.id));
      }
      return;
    }
    const P = c.s.p;
    const shape = c.t !== 'pen' && c.t !== 'hl';
    const tiny = shape && Math.hypot(P[1][0] - P[0][0], P[1][1] - P[0][1]) < 0.004;
    if (!cancelled && !tiny) {
      (this.ann.strokes[c.p.key] ||= []).push(c.s);
      this.undo.push({ add: [], del: [{ key: c.p.key, s: c.s }] });
      this.redo = [];
      this.changed();
      this.emitOps([{ key: c.p.key, s: c.s }], []);
    }
    this.redrawKey(c.p.key);
  }

  cancelStroke() {
    const c = this.cur;
    if (!c) return;
    this.cur = null;
    cancelAnimationFrame(c.raf);
    for (const s of this.surfaces(c.p.key)) s.base = null;
    if (c.lt) store.emit('live', { id: this.doc.id, key: c.p.key, s: null });
    this.redrawKey(c.p.key);
  }

  eraseAt(c, pt) {
    const arr = this.ann.strokes[c.p.key];
    if (!arr) return;
    const keep = [];
    let n = 0;
    for (const s of arr) {
      if (hit(s, pt[0], pt[1], ERASE_R)) {
        this.ann.removed[s.id] = Date.now();
        c.gone.push({ key: c.p.key, s });
        n++;
      } else keep.push(s);
    }
    if (n) { this.ann.strokes[c.p.key] = keep; this.redrawKey(c.p.key); }
  }

  // un dedo mueve, dos dedos mueven + zoom (cuando el dedo no dibuja)
  touchDown(e) {
    try { this.$stage.setPointerCapture(e.pointerId); } catch {}
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.pinch = null;
  }

  touchMove(e) {
    const t = this.touches.get(e.pointerId);
    const s = this.$scroll;
    if (this.touches.size === 1) {
      s.scrollBy(t.x - e.clientX, t.y - e.clientY);
      t.x = e.clientX; t.y = e.clientY;
      return;
    }
    t.x = e.clientX; t.y = e.clientY;
    const [a, b] = [...this.touches.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    if (!this.pinch) { this.pinch = { d, z: this.zoom, cx, cy }; return; }
    s.scrollBy(this.pinch.cx - cx, this.pinch.cy - cy);
    this.pinch.cx = cx; this.pinch.cy = cy;
    const r = s.getBoundingClientRect();
    const z = (this.pinch.z * d) / this.pinch.d;
    if (Math.abs(z - this.zoom) / this.zoom > 0.01) this.setZoom(z, cx - r.left, cy - r.top);
  }

  // ---------- texto ----------
  openText(p, pt) {
    const size = (10 + this.set.w * 2) / 800;
    const ta = el('textarea', { class: 'ink-text', rows: 1, cols: 12, spellcheck: 'false', placeholder: 'Texto…' });
    ta.style.left = pt[0] * 100 + '%';
    ta.style.top = `calc(var(--pw) * ${pt[1] - p.offY})`;
    ta.style.fontSize = `calc(var(--pw) * ${size})`;
    ta.style.color = this.set.c;
    ta.addEventListener('input', () => {
      const lines = ta.value.split('\n');
      ta.rows = lines.length;
      ta.cols = Math.max(12, ...lines.map((l) => l.length + 2));
    });
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { ta.value = ''; ta.blur(); }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) ta.blur();
    });
    ta.addEventListener('blur', () => this.commitText());
    p.el.append(ta);
    this.textEdit = { ta, p, pt, size, c: this.set.c };
    setTimeout(() => ta.focus(), 30);
  }

  commitText() {
    const t = this.textEdit;
    if (!t) return;
    this.textEdit = null;
    const text = t.ta.value.replace(/\s+$/, '');
    t.ta.remove();
    if (!text) return;
    const s = { id: newId(), t: 'text', c: t.c, w: t.size, p: [t.pt.slice(0, 2)], text };
    (this.ann.strokes[t.p.key] ||= []).push(s);
    this.undo.push({ add: [], del: [{ key: t.p.key, s }] });
    this.redo = [];
    this.changed();
    this.emitOps([{ key: t.p.key, s }], []);
    this.redrawKey(t.p.key);
  }

  // ---------- búsqueda ----------
  toggleFind(on, q) {
    this.$find.hidden = !on;
    if (!on) { this.findTok++; this.setMatches([]); this.$count.textContent = ''; return; }
    if (q != null) this.$q.value = q;
    this.$q.focus();
    this.$q.select();
    if (this.$q.value) this.runFind(this.$q.value);
  }

  setMatches(list) {
    this.matches = list;
    this.mi = list.length ? Math.min(Math.max(this.mi, 0), list.length - 1) : -1;
    this.byKey = new Map();
    list.forEach((m, i) => {
      if (!this.byKey.has(m.key)) this.byKey.set(m.key, []);
      this.byKey.get(m.key).push(i);
    });
    for (const p of this.pages) if (p.mounted) this.drawHits(p);
  }

  /** Texto de una página PDF con la posición de cada fragmento. */
  async pageText(i) {
    let c = this.textCache.get(i);
    if (c) return c;
    const page = await this.pdf.getPage(i + 1);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    let str = '';
    let segs = [];
    let eol = false, prev = null;
    for (const it of tc.items) {
      if (it.str) {
        const tx = pdfjs.Util.transform(vp.transform, it.transform);
        const fh = Math.hypot(tx[2], tx[3]) || it.height || 10;
        if (eol && prev) {
          // salto de línea: si cambia el tamaño de letra o hay mucho espacio, es otro bloque (título, párrafo)
          const gap = tx[5] - prev.y;
          str += Math.abs(fh - prev.h) > prev.h * 0.2 || gap > prev.h * 1.9 ? '\n' : ' ';
        }
        eol = false;
        segs.push({ s: str.length, n: it.str.length, x: tx[4] / vp.width, y: (tx[5] - fh * 0.85) / vp.width, w: it.width / vp.width, h: (fh * 1.1) / vp.width });
        str += it.str;
        prev = { y: tx[5], h: fh };
      }
      if (it.hasEOL) eol = true;
    }
    // página escaneada: usar el texto reconocido (OCR), si lo hay
    const pdfChars = str.replace(/\s/g, '').length;
    let ocr = false;
    if (needsOcr(pdfChars)) {
      const o = await store.getOcr(this.doc.id, i);
      if (o?.words?.length) ({ str, segs } = ocrText(o)), (ocr = true);
    }
    c = { ...fold(str), str, segs, pdfChars, ocr };
    this.textCache.set(i, c);
    return c;
  }

  noteMatches(key, nq) {
    const out = [];
    for (const s of this.ann.strokes[key] || []) {
      if (s.t !== 'text' || !foldText(s.text || '').includes(nq)) continue;
      const b = bounds(s);
      out.push({ key, y: b[1], rects: [{ x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1] }] });
    }
    return out;
  }

  async runFind(q) {
    const tok = ++this.findTok;
    const nq = foldText(q).trim();
    this.mi = -1;
    if (nq.length < 2) { this.setMatches([]); this.$count.textContent = ''; return; }
    const all = [];
    const occurrences = (t, fn) => {
      for (let k = t.indexOf(nq); k >= 0; k = t.indexOf(nq, k + nq.length)) fn(k);
    };
    const publish = (done) => {
      const first = this.mi < 0 && all.length;
      this.setMatches(all.slice());
      if (first) this.goMatch(0); else this.showCount(done);
      if (done && !all.length) this.$count.textContent = 'Sin resultados';
    };

    if (this.doc.type === 'pdf') {
      const n = this.pdf.numPages;
      for (let i = 0; i < n; i++) {
        let c;
        try { c = await this.pageText(i); } catch { continue; }
        if (tok !== this.findTok) return;
        const found = this.noteMatches(i, nq);
        occurrences(c.t, (k) => {
          const a = c.map[k], b = c.map[k + nq.length - 1] + 1;
          const rects = [];
          for (const sg of c.segs) {
            if (sg.s + sg.n <= a || sg.s >= b) continue;
            const f0 = (Math.max(a, sg.s) - sg.s) / sg.n, f1 = (Math.min(b, sg.s + sg.n) - sg.s) / sg.n;
            rects.push({ x: sg.x + sg.w * f0, y: sg.y, w: sg.w * (f1 - f0), h: sg.h });
          }
          if (rects.length) found.push({ key: i, y: rects[0].y, rects });
        });
        found.sort((x, y) => x.y - y.y);
        all.push(...found);
        if (found.length || i % 25 === 24) { publish(false); if (!all.length) this.$count.textContent = `Buscando… ${i + 1}/${n}`; }
      }
    } else if (this.doc.type === 'web') {
      const d = this.frame?.contentDocument;
      all.push(...this.noteMatches(0, nq));
      if (d?.body) {
        const w = d.createTreeWalker(d.body, NodeFilter.SHOW_TEXT);
        const range = d.createRange();
        for (let node = w.nextNode(); node; node = w.nextNode()) {
          if (/^(STYLE|SCRIPT|NOSCRIPT|TEMPLATE)$/.test(node.parentNode?.nodeName)) continue;
          const f = fold(node.data);
          occurrences(f.t, (k) => {
            range.setStart(node, f.map[k]);
            range.setEnd(node, f.map[k + nq.length - 1] + 1);
            const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0)
              .map((r) => ({ x: r.left / WEB_W, y: r.top / WEB_W, w: r.width / WEB_W, h: r.height / WEB_W }));
            if (rects.length) all.push({ key: 0, y: rects[0].y, rects });
          });
        }
      }
      all.sort((x, y) => x.y - y.y);
    } else {
      for (const p of this.pages) all.push(...this.noteMatches(p.key, nq).sort((x, y) => x.y - y.y));
    }
    if (tok === this.findTok) publish(true);
  }

  showCount(done = true) {
    const n = this.matches.length;
    this.$count.textContent = n ? `${this.mi + 1} / ${n}${done ? '' : '…'}` : '';
  }

  stepFind(dir) {
    const n = this.matches.length;
    if (!n) { if (this.$q.value) this.runFind(this.$q.value); return; }
    this.goMatch((this.mi + dir + n) % n);
  }

  goMatch(i) {
    const m = this.matches[i];
    if (!m) return;
    this.mi = i;
    const p = this.pages.find((x) => x.key === m.key && m.y >= x.offY - 1e-6 && m.y < x.offY + x.aspect) ||
      this.pages.find((x) => x.key === m.key);
    if (p) {
      const s = this.$scroll;
      s.scrollTop = p.el.offsetTop + (m.y - p.offY) * this.pw - s.clientHeight * 0.3;
      const x = m.rects[0].x * this.pw;
      if (x < s.scrollLeft || x > s.scrollLeft + s.clientWidth - 60) s.scrollLeft = Math.max(0, x - 60);
    }
    for (const q of this.pages) if (q.mounted) this.drawHits(q);
    this.showCount();
  }

  drawHits(p) {
    for (const h of p.el.querySelectorAll('.hit')) h.remove();
    const idx = this.byKey?.get(p.key);
    if (!idx || !p.ink) return;
    const y0 = p.offY, y1 = p.offY + p.aspect;
    for (const i of idx) {
      for (const r of this.matches[i].rects) {
        if (r.y + r.h < y0 || r.y > y1) continue;
        const h = el('div', { class: 'hit' + (i === this.mi ? ' cur' : '') });
        h.style.left = r.x * 100 + '%';
        h.style.width = r.w * 100 + '%';
        h.style.top = `calc(var(--pw) * ${r.y - p.offY})`;
        h.style.height = `calc(var(--pw) * ${r.h})`;
        p.el.insertBefore(h, p.ink);
      }
    }
  }

  /** Se reconoció el texto de una página: rehacer su capa de texto y sus marcas. */
  ocrUpdated(i) {
    this.textCache.delete(i);
    for (const p of this.pages) {
      if (p.i !== i || !p.mounted) continue;
      p.tl?.remove();
      p.tl = null;
      this.defs?.pdfMarks.delete(p.key);
      this.defs?.textLayer(p);
      this.defs?.drawMarks(p);
    }
  }

  // ---------- lectura en voz alta ----------
  toggleTts() {
    if (this.reader.$bar.hidden) this.reader.open();
    else this.reader.close();
  }

  setTtsMark(u, follow) {
    this.ttsMark = u;
    for (const p of this.pages) if (p.mounted) this.drawTts(p);
    if (!u || !follow || !this.$scroll) return;
    const p = this.pages.find((x) => x.key === u.key && u.y >= x.offY - 1e-6 && u.y < x.offY + x.aspect) ||
      this.pages.find((x) => x.key === u.key);
    if (!p) return;
    const last = u.rects[u.rects.length - 1] || { y: u.y, h: 0 };
    const top = p.el.offsetTop + (u.y - p.offY) * this.pw;
    const bottom = p.el.offsetTop + (last.y + last.h - p.offY) * this.pw;
    const s = this.$scroll;
    if (top < s.scrollTop + 40 || bottom > s.scrollTop + s.clientHeight - 40) {
      const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
      s.scrollTo({ top: Math.max(0, top - s.clientHeight * 0.3), behavior: reduce ? 'auto' : 'smooth' });
    }
  }

  drawTts(p) {
    for (const h of p.el.querySelectorAll('.ttsmark')) h.remove();
    const u = this.ttsMark;
    if (!u || u.key !== p.key || !p.ink) return;
    const y0 = p.offY, y1 = p.offY + p.aspect;
    for (const r of u.rects) {
      if (r.y + r.h < y0 || r.y > y1) continue;
      const h = el('div', { class: 'ttsmark' });
      h.style.left = r.x * 100 + '%';
      h.style.width = r.w * 100 + '%';
      h.style.top = `calc(var(--pw) * ${r.y - p.offY})`;
      h.style.height = `calc(var(--pw) * ${r.h})`;
      p.el.insertBefore(h, p.ink);
    }
  }

  // ---------- deshacer / rehacer ----------
  apply(op) {
    for (const e of op.del) {
      this.ann.strokes[e.key] = (this.ann.strokes[e.key] || []).filter((s) => s.id !== e.s.id);
      this.ann.removed[e.s.id] = Date.now();
    }
    for (const e of op.add) {
      e.s = { ...e.s, id: newId() }; // id nuevo: el anterior quedó marcado como borrado
      (this.ann.strokes[e.key] ||= []).push(e.s);
    }
    this.changed();
    this.redrawAll();
    this.emitOps(op.add.map((e) => ({ key: e.key, s: e.s })), op.del.map((e) => e.s.id));
    return { add: op.del, del: op.add };
  }
  doUndo() { if (this.undo.length) this.redo.push(this.apply(this.undo.pop())); this.updateUndo(); }
  doRedo() { if (this.redo.length) this.undo.push(this.apply(this.redo.pop())); this.updateUndo(); }
  updateUndo() {
    this.$undo.disabled = !this.undo.length;
    this.$redo.disabled = !this.redo.length;
  }

  changed() {
    this.updateUndo();
    clearTimeout(this.st);
    this.pending = true;
    this.st = setTimeout(() => this.flush(), 500);
  }

  async flush() {
    clearTimeout(this.st);
    if (!this.pending) return;
    this.pending = false;
    await store.putAnn(this.doc.id, this.ann);
    await store.saveDoc(this.doc);
  }

  // ---------- barra de herramientas ----------
  setTool(t) {
    this.commitText();
    this.tool = t;
    this.savePrefs();
    this.refreshTools();
  }
  setColor(c) {
    this.set.c = c;
    if (this.tool === 'hand' || this.tool === 'eraser') this.tool = 'pen';
    this.savePrefs();
    this.refreshTools();
  }
  refreshTools() {
    for (const b of this.$tools.querySelectorAll('.tool')) {
      b.setAttribute('aria-pressed', b.dataset.tool === this.tool);
    }
    const c = this.set.c;
    let found = false;
    for (const b of this.$tools.querySelectorAll('button.sw')) {
      const on = b.dataset.c === c;
      found ||= on;
      b.setAttribute('aria-pressed', on);
    }
    this.$custom.classList.toggle('on', !found);
    if (!found) this.$custom.value = c;
    this.$width.value = this.set.w;
    this.$stage.dataset.tool = this.tool;
    this.$stage.style.touchAction = this.tool === 'hand' || this.tool === 'select' ? 'pan-x pan-y' : 'none';
    if (this.tool !== 'select') { try { getSelection().removeAllRanges(); this.frame?.contentDocument?.getSelection()?.removeAllRanges(); } catch {} this.defs?.hide(); }
  }

  moreMenu(anchor) {
    const { doc } = this;
    menu(anchor, [
      {
        icon: 'finger', label: this.finger ? 'Dibujar con el dedo: sí (tocar para desactivar)' : 'Dibujar con el dedo: no (tocar para activar)',
        onClick: () => {
          this.finger = !this.finger; this.penSeen = true; this.savePrefs();
          toast(this.finger ? 'El dedo dibuja. Usa dos dedos para mover y hacer zoom.' : 'El dedo desplaza; el lápiz o el ratón dibujan.');
        },
      },
      this.opts.onShare && {
        icon: 'users', label: doc.space ? 'Compartido: invitar o ver participantes…' : 'Compartir o editar con otras personas…',
        onClick: () => this.opts.onShare(doc),
      },
      { icon: 'book', label: 'Glosario (mis definiciones)…', onClick: () => glossaryDialog() },
      doc.type === 'pdf' && { icon: 'scan', label: 'Reconocer texto de páginas escaneadas (OCR)…', onClick: () => this.ocr?.open() },
      this.opts.onFolder && { icon: 'folder', label: 'Mover a carpeta…' + (doc.folder ? ` (${doc.folder})` : ''), onClick: () => this.opts.onFolder(doc) },
      this.opts.onTags && {
        icon: 'tag', label: 'Etiquetas…' + (doc.tags?.length ? ` (${doc.tags.join(', ')})` : ''),
        onClick: () => this.opts.onTags(doc),
      },
      doc.type === 'canvas' && {
        icon: 'page', label: 'Tipo de papel…',
        onClick: () => menu(anchor, PAPERS.map(([id, label]) => ({
          label, onClick: () => {
            doc.paper = id;
            store.saveDoc(doc);
            for (const p of this.pages) p.el.dataset.paper = id;
          },
        }))),
      },
      doc.type !== 'web' && { icon: 'download', label: 'Exportar esta página como imagen', onClick: () => this.exportPage() },
      doc.sourceUrl && { icon: 'link', label: 'Abrir página original', onClick: () => window.open(doc.sourceUrl, '_blank', 'noopener') },
      '-',
      { icon: 'trash', danger: true, label: 'Borrar anotaciones de esta página', onClick: () => this.clearPage() },
    ]);
  }

  async clearPage() {
    const p = this.pages[this.curPage || 0];
    const arr = p && this.ann.strokes[p.key];
    if (!arr?.length) return toast('Esta página no tiene anotaciones.');
    if (!(await askConfirm('Borrar anotaciones', 'Se borrarán todas las anotaciones de esta página. Puedes deshacerlo.', 'Borrar'))) return;
    this.undo.push(this.apply({ add: [], del: arr.map((s) => ({ key: p.key, s })) }));
    this.redo = [];
    this.updateUndo();
  }

  async exportPage() {
    const p = this.pages[this.curPage || 0];
    if (!p) return;
    const W = 1800, H = Math.round(W * p.aspect);
    const c = el('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    if (this.doc.type === 'pdf') {
      const page = await this.pdf.getPage(p.i + 1);
      const v1 = page.getViewport({ scale: 1 });
      await page.render({ canvasContext: ctx, viewport: page.getViewport({ scale: W / v1.width }) }).promise;
    } else if (this.doc.type === 'image') ctx.drawImage(this.img, 0, 0, W, H);
    for (const s of this.strokesOf(p)) drawStroke(ctx, s, W, p.offY);
    c.toBlob((blob) => {
      const a = el('a', { href: URL.createObjectURL(blob), download: `${this.doc.title} - p${p.i + 1}.png` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }, 'image/png');
  }

  // ---------- navegación ----------
  onScroll() {
    if (this.sraf) return;
    this.sraf = requestAnimationFrame(() => {
      this.sraf = 0;
      const n = this.pages.length;
      if (!n || !this.$scroll) return;
      const y = this.$scroll.scrollTop + this.$scroll.clientHeight * 0.35;
      let lo = 0, hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (this.pages[mid].el.offsetTop <= y) lo = mid; else hi = mid - 1;
      }
      this.curPage = lo;
      this.bm?.updateButton();
      const web = this.doc.type === 'web';
      this.$page.hidden = web || (n === 1 && this.doc.type !== 'canvas');
      this.$page.textContent = `${lo + 1} / ${n}`;
      clearTimeout(this.pt);
      this.pt = setTimeout(() => this.savePos(), 800);
    });
  }

  savePos() {
    const p = this.pages[this.curPage];
    if (!p || !this.$scroll) return;
    const f = (this.$scroll.scrollTop - p.el.offsetTop) / (p.el.offsetHeight || 1);
    this.doc.lastPos = { i: p.i, f: Math.max(0, Math.min(1, f)) };
    this.doc.openedAt = Date.now();
    store.saveDoc(this.doc, { local: true });
  }

  async askPage() {
    const v = await askText('Ir a la página', { type: 'number', ok: 'Ir', value: String((this.curPage || 0) + 1), hint: `De 1 a ${this.pages.length}` });
    const n = parseInt(v, 10);
    if (n >= 1 && n <= this.pages.length) this.$scroll.scrollTop = this.pages[n - 1].el.offsetTop - 8;
  }

  onKey(e) {
    const modF = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f';
    if (e.target.closest('input, textarea, dialog') && !(modF && !e.target.closest('dialog'))) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); this.toggleFind(true); }
    else if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); this.bm.add(); toast('Marcador añadido.'); }
    else if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? this.doRedo() : this.doUndo(); }
    else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); this.doRedo(); }
    else if (mod && (e.key === '+' || e.key === '=')) { e.preventDefault(); this.setZoom(this.zoom * 1.2); }
    else if (mod && e.key === '-') { e.preventDefault(); this.setZoom(this.zoom / 1.2); }
    else if (mod && e.key === '0') { e.preventDefault(); this.setZoom(1); }
  }

  async close() {
    this.reader?.close();
    this.closed = true;
    this.ocr?.destroy();
    this.defs?.destroy();
    store.emit('view', { id: null });
    this.commitText();
    this.cancelStroke();
    this.savePos();
    clearTimeout(this.pt);
    clearTimeout(this.rt);
    clearTimeout(this.ft);
    this.findTok++;
    await this.flush();
    this.ac.abort();
    this.offStore?.();
    this.io.disconnect();
    this.ro?.disconnect();
    this.wro?.disconnect();
    for (const p of this.pages) p.task?.cancel();
    this.pdf?.destroy();
    if (this.url) URL.revokeObjectURL(this.url);
    store.releaseAnn(this.doc.id);
    this.root.innerHTML = '';
    this.$scroll = null;
    this.onClose?.();
  }
}
