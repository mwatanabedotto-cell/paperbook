// Marcadores de un documento: los tuyos (guardados con sus anotaciones, así se sincronizan)
// y el índice propio del PDF, si lo trae.
import { newId } from './store.js';
import { el, icon, toast, dialog, askText } from './ui.js';

export const BM_KEY = 'bm';

export class Bookmarks {
  constructor(v) {
    this.v = v;
  }

  list() {
    if (!this.v.ann) return [];
    return (this.v.ann.strokes[BM_KEY] || [])
      .filter((b) => b.t === 'bm')
      .sort((a, b) => a.i - b.i || a.f - b.f);
  }

  /** Posición que se está mirando: página y fracción dentro de ella. */
  here() {
    const v = this.v;
    const p = v.pages[v.curPage || 0];
    if (!p) return { i: 0, f: 0 };
    const f = (v.$scroll.scrollTop + 8 - p.el.offsetTop) / (p.el.offsetHeight || 1);
    return { i: p.i, f: Math.max(0, Math.min(0.95, Math.round(f * 1000) / 1000)) };
  }

  label(i) {
    return this.v.doc.type === 'web' ? 'Marcador' : `Página ${i + 1}`;
  }

  where(b) {
    if (this.v.doc.type === 'web') {
      const n = this.v.pages.length || 1;
      return `${Math.round(((b.i + b.f) / n) * 100)} % del documento`;
    }
    return `pág. ${b.i + 1}`;
  }

  add(name) {
    const { i, f } = this.here();
    const entry = { id: newId(), t: 'bm', name: String(name || this.label(i)).slice(0, 80), i, f, at: Date.now() };
    (this.v.ann.strokes[BM_KEY] ||= []).push(entry);
    this.saved([entry], []);
    return entry;
  }

  remove(b) {
    this.v.ann.strokes[BM_KEY] = (this.v.ann.strokes[BM_KEY] || []).filter((x) => x.id !== b.id);
    this.v.ann.removed[b.id] = Date.now();
    this.saved([], [b.id]);
  }

  rename(b, name) {
    this.v.ann.strokes[BM_KEY] = (this.v.ann.strokes[BM_KEY] || []).filter((x) => x.id !== b.id);
    this.v.ann.removed[b.id] = Date.now();
    const entry = { ...b, id: newId(), name: String(name).slice(0, 80), at: Date.now() };
    this.v.ann.strokes[BM_KEY].push(entry);
    this.saved([entry], [b.id]);
    return entry;
  }

  saved(add, del) {
    this.v.changed();
    this.v.emitOps(add.map((s) => ({ key: BM_KEY, s })), del);
    this.refresh();
  }

  go(i, f = 0) {
    const v = this.v;
    const p = v.pages[i];
    if (!p) return;
    v.$scroll.scrollTop = p.el.offsetTop + f * p.el.offsetHeight - 8;
  }

  /** Cinta en el borde de las páginas marcadas y estado del botón. */
  refresh() {
    for (const p of this.v.pages) if (p.mounted) this.drawRibbons(p);
    this.updateButton();
  }

  drawRibbons(p) {
    for (const r of p.el.querySelectorAll('.bmribbon')) r.remove();
    for (const b of this.list()) {
      if (b.i !== p.i) continue;
      const r = el('div', { class: 'bmribbon', title: b.name, html: icon('bookmark') });
      r.style.top = `calc(${b.f * 100}% + 2px)`;
      p.el.append(r);
    }
  }

  updateButton() {
    const btn = this.v.$bmBtn;
    if (!btn) return;
    const cur = this.v.curPage || 0;
    btn.classList.toggle('marked', this.list().some((b) => b.i === cur));
  }

  /** Índice del PDF (marcadores que trae el propio archivo). */
  async outline() {
    const pdf = this.v.pdf;
    if (!pdf) return [];
    if (this.outlineCache) return this.outlineCache;
    const out = [];
    const walk = async (items, depth) => {
      for (const it of items || []) {
        if (out.length >= 400) return;
        let i = null, f = 0;
        try {
          let dest = it.dest;
          if (typeof dest === 'string') dest = await pdf.getDestination(dest);
          if (Array.isArray(dest)) {
            const ref = dest[0];
            i = typeof ref === 'object' && ref ? await pdf.getPageIndex(ref) : Number.isInteger(ref) ? ref : null;
            if (i != null && dest[1]?.name === 'XYZ' && typeof dest[3] === 'number') {
              const vp = (await pdf.getPage(i + 1)).getViewport({ scale: 1 });
              f = Math.max(0, Math.min(0.95, 1 - dest[3] / vp.viewBox[3]));
            }
          }
        } catch {}
        out.push({ title: (it.title || '').trim() || 'Sin título', depth, i, f });
        await walk(it.items, depth + 1);
      }
    };
    try { await walk(await pdf.getOutline(), 0); } catch {}
    this.outlineCache = out;
    return out;
  }

  open() {
    const v = this.v;
    return dialog('Marcadores', (dlg, close) => {
      const mine = el('div', { class: 'bmlist' });
      const toc = el('div', { class: 'bmtoc' });
      const go = (i, f) => { close(null); setTimeout(() => this.go(i, f), 30); };

      const drawMine = () => {
        const list = this.list();
        mine.replaceChildren(...(list.length ? list.map((b) => el('div', { class: 'bmitem' },
          el('button', { class: 'bmgo', onclick: () => go(b.i, b.f) },
            el('span', { class: 'bmicon', html: icon('bookmark') }),
            el('span', { class: 'bmname' }, b.name),
            el('span', { class: 'hint' }, this.where(b))),
          el('button', { class: 'ib', title: 'Cambiar nombre', 'aria-label': 'Cambiar nombre de ' + b.name, html: icon('edit'), onclick: async () => {
            const name = await askText('Nombre del marcador', { value: b.name });
            if (name) { this.rename(b, name); drawMine(); }
          } }),
          el('button', { class: 'ib', title: 'Quitar marcador', 'aria-label': 'Quitar ' + b.name, html: icon('trash'), onclick: () => {
            this.remove(b);
            drawMine();
          } }))) : [el('p', { class: 'hint' }, 'Aún no hay marcadores. Ve a la página que quieras guardar y pulsa «Marcar esta página».')]));
      };

      const { i } = this.here();
      const add = el('button', { class: 'btn primary', html: icon('bookmark') + `<span>Marcar ${v.doc.type === 'web' ? 'este punto' : 'esta página (' + (i + 1) + ')'}</span>`, onclick: async () => {
        const b = this.add();
        drawMine();
        toast(`Marcador añadido: ${b.name}.`);
        const name = await askText('Nombre del marcador', { value: b.name, hint: 'Opcional: por ejemplo «Tabla de antibióticos» o «Repasar».', ok: 'Guardar' });
        const cur = this.list().find((x) => x.id === b.id);
        if (name && cur && name !== cur.name) { this.rename(cur, name); drawMine(); }
      } });

      dlg.append(el('div', { class: 'row' }, add), el('h3', { class: 'bmh' }, 'Tus marcadores'), mine);
      if (v.doc.type === 'pdf') {
        dlg.append(toc);
        this.outline().then((items) => {
          if (!items.length) return;
          toc.replaceChildren(el('h3', { class: 'bmh' }, 'Índice del PDF'),
            el('div', { class: 'tocitems' }, ...items.map((t) => el('button', {
              class: 'tocitem', style: `--d:${Math.min(t.depth, 4)}`, disabled: t.i == null,
              onclick: () => go(t.i, t.f),
            }, el('span', {}, t.title), t.i != null ? el('span', { class: 'hint' }, `pág. ${t.i + 1}`) : null))));
        });
      }
      dlg.append(el('div', { class: 'row end' }, el('button', { class: 'btn', onclick: () => close(null) }, 'Cerrar')));
      drawMine();
    });
  }
}
