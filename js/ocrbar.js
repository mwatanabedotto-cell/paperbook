// Barra «Reconocer texto» del visor: ofrece el OCR en PDF escaneados y muestra el progreso.
// Empieza por la página que estás viendo y sigue con las demás mientras lees.
import { store } from './store.js';
import { setPageText } from './search.js';
import { recognizePage, stopWorker, needsOcr, ocrText, OCR_LANGS, defaultLang, rememberLang } from './ocr.js';
import { el, icon, toast } from './ui.js';

export class OcrBar {
  constructor(v) {
    this.v = v;
    this.state = 'off'; // off | offer | running | done | error
    this.lang = defaultLang();
    this.done = new Set();
    this.msg = '';
    this.$bar = el('div', { class: 'ocrbar', hidden: true, role: 'region', 'aria-label': 'Reconocer texto' });
  }

  get total() { return this.v.pdf?.numPages || 0; }

  /** Al abrir un PDF: ¿parece escaneado? */
  async detect() {
    const v = this.v;
    if (v.doc.type !== 'pdf' || !v.pdf) return;
    const sample = Math.min(this.total, 3);
    let scanned = 0;
    for (let i = 0; i < sample; i++) {
      try { if (needsOcr((await v.pageText(i)).pdfChars)) scanned++; } catch {}
    }
    this.scanned = sample > 0 && scanned === sample;
    this.done = await store.ocrPages(v.doc.id);
    if (this.scanned && this.done.size < this.total && !v.doc.ocrDismissed && !v.closed) this.show('offer');
  }

  /** Desde el menú ⋯ */
  async open() {
    this.done = await store.ocrPages(this.v.doc.id);
    this.show(this.state === 'running' ? 'running' : 'offer');
  }

  show(state) {
    this.state = state;
    this.render();
  }

  hide() {
    this.$bar.hidden = true;
    if (this.state !== 'running') this.state = 'off';
  }

  status(t) {
    this.msg = t;
    if (this.state === 'running') this.render();
  }

  render() {
    const n = this.total;
    const kids = [el('span', { class: 'ocricon', html: icon('scan') })];
    const close = el('button', {
      class: 'ib', title: 'Cerrar', 'aria-label': 'Cerrar',  html: icon('close'),
      onclick: () => {
        if (this.state === 'offer' && !this.done.size) {
          this.v.doc.ocrDismissed = true;
          store.saveDoc(this.v.doc, { local: true });
        }
        this.hide();
      },
    });
    if (this.state === 'running') {
      const pct = n ? Math.round((this.done.size / n) * 100) : 0;
      kids.push(
        el('div', { class: 'ocrtext' },
          el('span', {}, this.msg || 'Reconociendo texto…'),
          el('span', { class: 'hint' }, `${this.done.size} de ${n} páginas listas. Puedes seguir leyendo.`),
          el('span', { class: 'ocrprog', style: `--p:${pct}%`, role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100 })),
        el('button', { class: 'btn', onclick: () => this.pause() }, 'Pausar'));
    } else if (this.state === 'done') {
      kids.push(el('div', { class: 'ocrtext' },
        el('span', {}, this.msg),
        el('span', { class: 'hint' }, 'Usa «Seleccionar texto» para seleccionar y definir términos, la lupa para buscar y el altavoz para escuchar.')), close);
    } else {
      const lang = el('select', {
        class: 'tsel', id: 'ocr-lang', 'aria-label': 'Idioma del documento',
        onchange: (e) => { this.lang = e.target.value; },
      }, ...OCR_LANGS.map(([k, label]) => el('option', { value: k, selected: k === this.lang }, label)));
      const text = this.state === 'error' ? this.msg
        : this.done.size ? `Texto reconocido en ${this.done.size} de ${n} páginas.`
          : this.scanned ? 'Este PDF está escaneado: su texto no se puede seleccionar, buscar ni escuchar.'
            : 'Reconoce el texto de las páginas que no lo tienen (por ejemplo, páginas escaneadas).';
      kids.push(
        el('div', { class: 'ocrtext' }, el('span', {}, text),
          el('span', { class: 'hint' }, 'Se hace en este dispositivo, sin internet. Elige el idioma del documento.')),
        lang,
        el('button', { class: 'btn primary', onclick: () => this.run() }, this.done.size ? 'Continuar' : 'Reconocer texto'),
        close);
    }
    this.$bar.classList.toggle('error', this.state === 'error');
    this.$bar.replaceChildren(...kids);
    this.$bar.hidden = false;
  }

  async run() {
    const v = this.v;
    if (this.state === 'running') return;
    rememberLang(this.lang);
    this.stop = false;
    this.msg = 'Preparando el reconocedor…';
    this.show('running');
    const n = this.total;
    const start = v.curPage || 0;
    const order = [...Array(n).keys()].slice(start).concat([...Array(start).keys()]);
    let made = 0;
    try {
      for (const i of order) {
        if (this.stop || v.closed) break;
        if (this.done.has(i)) continue;
        const c = await v.pageText(i);
        if (!needsOcr(c.pdfChars)) continue; // la página ya tiene texto propio
        this.status(`Reconociendo la página ${i + 1}…`);
        const o = await recognizePage(v.pdf, i, this.lang, (t) => this.status(t));
        if (v.closed) break;
        await store.putOcr(v.doc.id, i, o);
        await setPageText(v.doc.id, i, ocrText(o).str);
        this.done.add(i);
        made++;
        v.ocrUpdated(i);
      }
    } catch (e) {
      if (v.closed) return;
      console.warn('ocr', e);
      this.msg = 'No se pudo reconocer el texto: ' + (e?.message || e);
      await stopWorker();
      return this.show('error');
    }
    if (v.closed) return;
    if (this.stop) {
      this.show('offer');
      return;
    }
    await stopWorker();
    this.msg = made || this.done.size
      ? `Listo: texto reconocido en ${this.done.size} ${this.done.size === 1 ? 'página' : 'páginas'}.`
      : 'Todas las páginas ya tenían texto: no hay nada que reconocer.';
    this.show('done');
    if (made) toast('Texto reconocido.');
  }

  pause() {
    this.stop = true;
    this.msg = 'Pausando al terminar esta página…';
    this.render();
  }

  destroy() {
    this.stop = true;
    if (this.state === 'running') stopWorker();
  }
}
