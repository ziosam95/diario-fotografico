'use strict';

/* ============================================================
   Diario fotografico — tutto resta sul telefono (IndexedDB)
   ============================================================ */

const DB_NAME = 'diario-fotografico';
const DB_VERSION = 1;
const FULL_MAX = 1600;   // lato lungo delle foto salvate (px)
const THUMB = 360;       // miniature quadrate (px)

/* ---------- Database ---------- */

let dbPromise;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('days')) d.createObjectStore('days', { keyPath: 'date' });
        if (!d.objectStoreNames.contains('photos')) {
          const s = d.createObjectStore('photos', { keyPath: 'id', autoIncrement: true });
          s.createIndex('date', 'date');
        }
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbPromise;
}

const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

async function tx(stores, mode, fn) {
  const d = await db();
  const t = d.transaction(stores, mode);
  const done = new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
  const result = fn(t);
  await done;
  return result;
}

const getDay = (date) => tx('days', 'readonly', (t) => req(t.objectStore('days').get(date)));

/* Ogni giorno: { date, text, grateful: [..], updated }. Cambia solo i campi passati; se resta tutto vuoto, il giorno si cancella. */
const hasGrateful = (g) => Array.isArray(g) && g.some((x) => x.trim());
function saveDay(date, patch) {
  return tx('days', 'readwrite', (t) => {
    const s = t.objectStore('days');
    s.get(date).onsuccess = (e) => {
      const next = { text: '', ...e.target.result, ...patch, date, updated: Date.now() };
      if (Array.isArray(next.grateful)) {
        const g = next.grateful.slice();
        while (g.length && !g[g.length - 1].trim()) g.pop();   // via le righe vuote in fondo
        if (g.length) next.grateful = g; else delete next.grateful;
      }
      if (next.text.trim() || hasGrateful(next.grateful)) s.put(next);
      else s.delete(date);
    };
  });
}
const saveText = (date, text) => saveDay(date, { text });

/* Ordine delle foto di un giorno: `pos` se l'utente ha scelto la prima foto, altrimenti l'ordine di inserimento */
const sortKey = (p) => p.pos ?? p.id;
const byOrder = (a, b) => sortKey(a) - sortKey(b);

const getPhotos = (date) => tx('photos', 'readonly', (t) => req(t.objectStore('photos').index('date').getAll(date)).then((l) => l.sort(byOrder)));
const addPhoto = (p) => tx('photos', 'readwrite', (t) => req(t.objectStore('photos').add(p)));
const updatePhoto = (p) => tx('photos', 'readwrite', (t) => req(t.objectStore('photos').put(p)));
/* Salva l'ordine attuale: posizione 0, 1, 2… (la prima è la copertina del giorno) */
const savePhotoOrder = (list) => tx('photos', 'readwrite', (t) => {
  const st = t.objectStore('photos');
  list.forEach((p, k) => { if (p.pos !== k) { p.pos = k; st.put(p); } });
});
const deletePhoto = (id) => tx('photos', 'readwrite', (t) => t.objectStore('photos').delete(id));

/** Per un intervallo di date: { 'YYYY-MM-DD': { text: bool, thumb: Blob|null } } */
function summary(from, to) {
  const range = IDBKeyRange.bound(from, to);
  return tx(['days', 'photos'], 'readonly', (t) => {
    const out = {};
    const get = (d) => (out[d] ||= { text: false, thumb: null });
    const p1 = req(t.objectStore('days').getAllKeys(range)).then((keys) => keys.forEach((k) => { get(k).text = true; }));
    const firstKey = {};                     // per ogni giorno, la prima foto secondo l'ordine scelto
    const p2 = new Promise((res, rej) => {
      const c = t.objectStore('photos').index('date').openCursor(range);
      c.onsuccess = () => {
        const cur = c.result;
        if (!cur) return res();
        const k = sortKey(cur.value);
        if (!(cur.key in firstKey) || k < firstKey[cur.key]) { firstKey[cur.key] = k; get(cur.key).thumb = cur.value.thumb; }
        cur.continue();
      };
      c.onerror = () => rej(c.error);
    });
    return Promise.all([p1, p2]).then(() => out);
  });
}

/* ---------- Date ---------- */

const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;          // m = 0..11
const todayISO = () => { const n = new Date(); return iso(n.getFullYear(), n.getMonth(), n.getDate()); };
const parseISO = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const toISO = (dt) => iso(dt.getFullYear(), dt.getMonth(), dt.getDate());
const addDays = (s, n) => { const d = parseISO(s); d.setDate(d.getDate() + n); return toISO(d); };
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const fmtMonth = new Intl.DateTimeFormat('it-IT', { month: 'long', year: 'numeric' });
const fmtLong = new Intl.DateTimeFormat('it-IT', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const fmtTime = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' });
const isValidISO = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && toISO(parseISO(s)) === s;

/* ---------- Piccoli aiuti per il DOM ---------- */

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;        // solo per icone SVG fisse, mai testo dell'utente
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
  return el;
}

const ICONS = {
  back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  prev: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>',
  camera: '<svg viewBox="0 0 24 24"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  gallery: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 16l5-5 4 4 3-3 6 6"/><circle cx="16" cy="9" r="1.5"/></svg>',
  backup: '<svg viewBox="0 0 24 24"><path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 17v3h16v-3"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg>',
  sun: '<svg viewBox="0 0 24 24"><path d="M3 18h18M7 18a5 5 0 0 1 10 0"/><path d="M12 6v3M5.6 9.6l2 2M18.4 9.6l-2 2M3 14h2M19 14h2"/></svg>',
};
const icon = (name) => h('span', { class: 'icon', 'aria-hidden': 'true', html: ICONS[name] });

let objectURLs = [];
function blobURL(blob) { const u = URL.createObjectURL(blob); objectURLs.push(u); return u; }

let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

/* ---------- Router ---------- */

const view = document.getElementById('view');
let leaveHooks = [];
let routeToken = 0;

function go(hash, replace = false) {
  if (replace) location.replace(hash); else location.hash = hash;
}

async function route() {
  const token = ++routeToken;
  for (const fn of leaveHooks) { try { await fn(); } catch (e) { console.error(e); } }
  leaveHooks = [];
  const old = objectURLs; objectURLs = [];

  const hash = location.hash || '#/';
  let screen;
  let m;
  document.querySelector('.viewer')?.remove();
  if (pinConfig() && !unlocked) screen = renderLock();
  else if ((m = hash.match(/^#\/giorno\/(\d{4}-\d{2}-\d{2})$/)) && isValidISO(m[1])) screen = await renderDay(m[1]);
  else if ((m = hash.match(/^#\/riflessione(?:\/(\d{1,2}))?$/))) screen = renderReflection(m[1] ? +m[1] : null);
  else if (hash === '#/backup') screen = await renderBackup();
  else if (hash === '#/pin') screen = renderPinSetup('set');
  else if (hash === '#/pin/rimuovi') screen = renderPinSetup('remove');
  else if ((m = hash.match(/^#\/mese\/(\d{4})-(\d{2})$/))) screen = await renderMonth(+m[1], +m[2] - 1);
  else { const n = new Date(); screen = await renderMonth(n.getFullYear(), n.getMonth()); }

  if (token !== routeToken) return;          // nel frattempo l'utente ha cambiato pagina
  view.replaceChildren(screen);
  old.forEach((u) => URL.revokeObjectURL(u));
  window.scrollTo(0, 0);
}

/* Swipe orizzontale (mese/giorno precedente e successivo) */
function onSwipe(el, left, right) {
  let x0, y0, t0;
  el.addEventListener('touchstart', (e) => {
    if (e.target.closest('textarea, .viewer')) { x0 = null; return; }
    const p = e.changedTouches[0]; x0 = p.clientX; y0 = p.clientY; t0 = Date.now();
  }, { passive: true });
  el.addEventListener('touchend', (e) => {
    if (x0 == null) return;
    const p = e.changedTouches[0]; const dx = p.clientX - x0; const dy = p.clientY - y0;
    if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.8 && Date.now() - t0 < 600) (dx < 0 ? left : right)();
  }, { passive: true });
}

/* ---------- Schermata: mese ---------- */

async function renderMonth(y, m) {
  const first = new Date(y, m, 1);
  const daysIn = new Date(y, m + 1, 0).getDate();
  const data = await summary(iso(y, m, 1), iso(y, m, daysIn));
  const today = todayISO();
  const prev = new Date(y, m - 1, 1), next = new Date(y, m + 1, 1);
  const monthHash = (d) => `#/mese/${d.getFullYear()}-${pad(d.getMonth() + 1)}`;

  const grid = h('div', { class: 'cal' });
  ['L', 'M', 'M', 'G', 'V', 'S', 'D'].forEach((w) => grid.append(h('div', { class: 'wd', 'aria-hidden': 'true' }, w)));
  const lead = (first.getDay() + 6) % 7;     // settimana che parte da lunedì
  for (let i = 0; i < lead; i++) grid.append(h('div', { class: 'cell empty' }));
  for (let d = 1; d <= daysIn; d++) {
    const date = iso(y, m, d);
    const info = data[date];
    const cls = ['cell'];
    if (date === today) cls.push('today');
    if (date > today) cls.push('future');
    if (info?.thumb) cls.push('has-photo');
    const cell = h('a', { class: cls.join(' '), href: `#/giorno/${date}`, 'aria-label': cap(fmtLong.format(parseISO(date))) + (info ? ' — con contenuti' : '') },
      h('span', { class: 'num' }, d),
      info?.text && !info?.thumb ? h('span', { class: 'dot', 'aria-hidden': 'true' }) : null);
    if (info?.thumb) cell.style.backgroundImage = `url("${blobURL(info.thumb)}")`;
    grid.append(cell);
  }

  const filled = Object.keys(data).length;
  const screen = h('section', { class: 'screen month' },
    h('header', { class: 'topbar' },
      h('h1', { class: 'brand' }, 'Diario'),
      h('a', { class: 'iconbtn', href: '#/backup', 'aria-label': 'Backup e impostazioni' }, icon('backup'))),
    h('div', { class: 'monthnav' },
      h('button', { class: 'iconbtn', 'aria-label': 'Mese precedente', onclick: () => go(monthHash(prev), true) }, icon('prev')),
      h('h2', {}, cap(fmtMonth.format(first))),
      h('button', { class: 'iconbtn', 'aria-label': 'Mese successivo', onclick: () => go(monthHash(next), true) }, icon('next'))),
    grid,
    h('p', { class: 'muted center small' }, filled === 0 ? 'Nessuna pagina in questo mese.' : filled === 1 ? '1 giorno con ricordi in questo mese' : `${filled} giorni con ricordi in questo mese`),
    h('a', { class: 'btn primary wide', href: `#/giorno/${today}` }, 'Scrivi la pagina di oggi'),
    h('a', { class: 'btn reflect wide', href: '#/riflessione' }, icon('sun'), 'La riflessione del giorno'),
  );

  // "Un anno fa oggi"
  const ago = today.replace(/^\d{4}/, (yy) => String(+yy - 1));
  const agoISO = isValidISO(ago) ? ago : ago.slice(0, 8) + '28';   // 29 febbraio → 28
  const [agoDay, agoPhotos] = await Promise.all([getDay(agoISO), getPhotos(agoISO)]);
  if (agoDay || agoPhotos.length) {
    const card = h('a', { class: 'memory', href: `#/giorno/${agoISO}` },
      agoPhotos[0] ? h('img', { src: blobURL(agoPhotos[0].thumb), alt: '' }) : null,
      h('div', {},
        h('div', { class: 'eyebrow' }, 'Un anno fa oggi'),
        h('div', { class: 'memory-text' }, agoDay?.text ? agoDay.text.slice(0, 140) : hasGrateful(agoDay?.grateful) ? `Grato per: ${agoDay.grateful.filter((x) => x.trim()).join(', ')}`.slice(0, 140) : `${agoPhotos.length} foto`)));
    screen.append(card);
  }

  onSwipe(screen, () => go(monthHash(next), true), () => go(monthHash(prev), true));
  return screen;
}

/* ---------- Schermata: giorno ---------- */

async function renderDay(date) {
  const [day, photos] = await Promise.all([getDay(date), getPhotos(date)]);
  const back = `#/mese/${date.slice(0, 7)}`;

  // --- Testo con salvataggio automatico ---
  const status = h('span', { class: 'status muted small' }, day ? `Salvato · ${fmtTime.format(day.updated)}` : '');
  const area = h('textarea', { class: 'page', placeholder: 'Com\'è andata oggi? Cosa vuoi ricordare?', 'aria-label': 'Testo del giorno' });
  area.value = day?.text || '';
  let timer = null, dirty = false;
  const flush = async () => {
    clearTimeout(timer); timer = null;
    if (!dirty) return;
    dirty = false;
    await saveText(date, area.value);
    status.textContent = `Salvato · ${fmtTime.format(Date.now())}`;
  };
  const autosize = () => { area.style.height = 'auto'; area.style.height = Math.max(area.scrollHeight, 220) + 'px'; };
  area.addEventListener('input', () => { dirty = true; status.textContent = 'Salvataggio…'; clearTimeout(timer); timer = setTimeout(flush, 700); autosize(); });
  area.addEventListener('blur', flush);
  const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
  document.addEventListener('visibilitychange', onHide);
  leaveHooks.push(async () => { document.removeEventListener('visibilitychange', onHide); await flush(); });
  requestAnimationFrame(autosize);

  // --- Oggi sono grato per: 3 righe numerate, se ne possono aggiungere altre ---
  const gStatus = h('span', { class: 'status muted small' });
  const gList = h('ol', { class: 'grateful' });
  const gInputs = [];
  let gTimer = null, gDirty = false;
  const gFlush = async () => {
    clearTimeout(gTimer); gTimer = null;
    if (!gDirty) return;
    gDirty = false;
    await saveDay(date, { grateful: gInputs.map((x) => x.value) });
    gStatus.textContent = `Salvato · ${fmtTime.format(Date.now())}`;
  };
  const gFits = [];
  const onResize = () => gFits.forEach((f) => f());
  window.addEventListener('resize', onResize);
  const addRow = (value = '', focus = false) => {
    const n = gInputs.length + 1;
    const input = h('textarea', { rows: 1, class: 'grateful-input', maxlength: 300, enterkeyhint: 'next',
      placeholder: n === 1 ? 'Una cosa bella di oggi…' : '', 'aria-label': `Cosa per cui sei grato, numero ${n}` });
    input.value = value;
    // Riga che va a capo da sola: la casella cresce con il testo (Invio passa alla riga dopo, non va a capo)
    const fit = () => { input.style.height = 'auto'; input.style.height = input.scrollHeight + 'px'; };
    gFits.push(fit);
    input.addEventListener('input', () => { if (/\n/.test(input.value)) input.value = input.value.replace(/\s*\n+\s*/g, ' '); fit(); });
    input.addEventListener('input', () => { gDirty = true; gStatus.textContent = 'Salvataggio…'; clearTimeout(gTimer); gTimer = setTimeout(gFlush, 700); });
    input.addEventListener('blur', gFlush);
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const i = gInputs.indexOf(input);
      if (gInputs[i + 1]) gInputs[i + 1].focus(); else addRow('', true);
    });
    gInputs.push(input);
    gList.append(h('li', {}, h('span', { class: 'grateful-n', 'aria-hidden': 'true' }, `${n}.`), input));
    requestAnimationFrame(fit);
    if (focus) input.focus();
  };
  const savedG = day?.grateful || [];
  for (let k = 0; k < Math.max(3, savedG.length); k++) addRow(savedG[k] || '');
  const gHide = () => { if (document.visibilityState === 'hidden') gFlush(); };
  document.addEventListener('visibilitychange', gHide);
  leaveHooks.push(async () => { document.removeEventListener('visibilitychange', gHide); window.removeEventListener('resize', onResize); await gFlush(); });

  // --- Foto ---
  const grid = h('div', { class: 'photos' });
  const list = photos.slice();
  let ordering = false;
  const countEl = h('span', { class: 'muted small' });
  const orderBtn = h('button', { class: 'orderbtn', onclick: () => { ordering = !ordering; drawPhotos(); } });
  const orderHint = h('p', { class: 'small muted order-hint' }, 'Usa le frecce per spostare le foto. La prima è la copertina del giorno nel calendario: tocca ★ per mettere una foto al primo posto.');
  const move = async (from, to) => {
    if (to < 0 || to >= list.length) return;
    const [p] = list.splice(from, 1); list.splice(to, 0, p);
    drawPhotos();
    try { await savePhotoOrder(list); } catch (e) { console.error(e); toast('Ordine non salvato, riprova'); }
  };
  const drawPhotos = () => {
    countEl.textContent = list.length ? String(list.length) : '';
    orderBtn.hidden = list.length < 2;
    if (list.length < 2) ordering = false;
    orderBtn.textContent = ordering ? 'Fatto' : 'Riordina';
    orderBtn.classList.toggle('on', ordering);
    orderHint.hidden = !ordering;
    grid.classList.toggle('ordering', ordering);
    if (ordering) {
      grid.replaceChildren(...list.map((p, i) => h('div', { class: 'thumb edit' + (i === 0 ? ' first' : '') },
        h('img', { src: blobURL(p.thumb), alt: `Foto ${i + 1}` }),
        h('span', { class: 'ord-n' }, i + 1),
        i === 0 ? h('span', { class: 'cover-tag' }, '★ Copertina')
          : h('button', { class: 'ord-btn star', 'aria-label': `Metti la foto ${i + 1} come copertina`, onclick: () => move(i, 0) }, '★'),
        h('div', { class: 'ord-arrows' },
          h('button', { class: 'ord-btn', disabled: i === 0, 'aria-label': `Sposta la foto ${i + 1} prima`, onclick: () => move(i, i - 1) }, icon('prev')),
          h('button', { class: 'ord-btn', disabled: i === list.length - 1, 'aria-label': `Sposta la foto ${i + 1} dopo`, onclick: () => move(i, i + 1) }, icon('next'))))));
      grid.classList.remove('none');
      return;
    }
    grid.replaceChildren(...list.map((p, i) =>
      h('button', { class: i === 0 && list.length > 1 ? 'thumb first' : 'thumb', 'aria-label': i === 0 ? 'Apri foto 1, la copertina del giorno' : `Apri foto ${i + 1}`,
        onclick: () => openViewer(list, i,
          (removed) => { list.splice(list.indexOf(removed), 1); drawPhotos(); },
          (chosen) => { list.splice(list.indexOf(chosen), 1); list.unshift(chosen); drawPhotos(); }) },
      h('img', { src: blobURL(p.thumb), alt: '' }))));
    grid.classList.toggle('none', list.length === 0);
  };
  drawPhotos();

  const busy = h('p', { class: 'muted small', hidden: true }, 'Sto preparando le foto…');
  const handleFiles = async (files) => {
    if (!files?.length) return;
    busy.hidden = false;
    let ok = 0;
    for (const file of files) {
      try {
        const { full, thumb } = await processImage(file);
        const rec = { date, full, thumb, created: Date.now(), name: file.name || '' };
        rec.id = await addPhoto(rec);
        list.push(rec); ok++; drawPhotos();
      } catch (e) { console.error(e); toast('Una foto non è stata letta: formato non supportato?'); }
    }
    busy.hidden = true;
    if (ok) toast(ok === 1 ? 'Foto aggiunta' : `${ok} foto aggiunte`);
  };
  const camInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: (e) => { handleFiles([...e.target.files]); e.target.value = ''; } });
  const galInput = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: (e) => { handleFiles([...e.target.files]); e.target.value = ''; } });

  const isToday = date === todayISO();
  const screen = h('section', { class: 'screen day' },
    h('header', { class: 'topbar' },
      h('a', { class: 'iconbtn', href: back, 'aria-label': 'Torna al calendario' }, icon('back')),
      h('div', { class: 'daynav' },
        h('button', { class: 'iconbtn', 'aria-label': 'Giorno precedente', onclick: () => go(`#/giorno/${addDays(date, -1)}`, true) }, icon('prev')),
        h('button', { class: 'iconbtn', 'aria-label': 'Giorno successivo', onclick: () => go(`#/giorno/${addDays(date, 1)}`, true) }, icon('next')))),
    h('div', { class: 'dayhead' },
      h('div', { class: 'eyebrow' }, isToday ? 'Oggi' : date < todayISO() ? 'Ricordo' : 'In programma'),
      h('h1', { class: 'daytitle' }, cap(fmtLong.format(parseISO(date))))),
    h('div', { class: 'block' },
      h('div', { class: 'blockhead' }, h('h2', {}, 'Le foto del giorno'), h('div', { class: 'blockhead-right' }, countEl, orderBtn)),
      orderHint, grid, busy,
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: () => { pickingFiles = true; camInput.click(); } }, icon('camera'), 'Scatta'),
        h('button', { class: 'btn', onclick: () => { pickingFiles = true; galInput.click(); } }, icon('gallery'), 'Dalla galleria')),
      camInput, galInput),
    h('div', { class: 'block paper' },
      h('div', { class: 'blockhead' }, h('h2', {}, 'La pagina'), status),
      area),
    h('div', { class: 'block paper grateful-block' },
      h('div', { class: 'blockhead' }, h('h2', {}, 'Oggi sono grato per'), gStatus),
      gList,
      h('button', { class: 'addrow', onclick: () => addRow('', true) }, '+ Aggiungi una riga')),
  );
  onSwipe(screen, () => go(`#/giorno/${addDays(date, 1)}`, true), () => go(`#/giorno/${addDays(date, -1)}`, true));
  return screen;
}

/* ---------- Schermata: riflessione del giorno ---------- */

/** Numero 1..N della riflessione di oggi: cambia ogni giorno e ricomincia a ciclo. */
function todayReflection() {
  const n = new Date();
  const doy = Math.floor((Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()) - Date.UTC(n.getFullYear(), 0, 1)) / 864e5);
  return (doy % RIFLESSIONI.length) + 1;
}

function renderReflection(num) {
  const total = RIFLESSIONI.length;
  const todayNum = todayReflection();
  const k = num >= 1 && num <= total ? num : todayNum;
  const r = RIFLESSIONI[k - 1];
  const isToday = k === todayNum;
  const at = (d) => `#/riflessione/${((k - 1 + d + total) % total) + 1}`;

  // Intenzione: si aggiunge in fondo alla pagina di oggi del diario
  const intent = h('textarea', { class: 'intent', rows: 3, placeholder: 'Oggi voglio…', 'aria-label': 'La tua intenzione per oggi' });
  const saved = h('p', { class: 'small muted', role: 'status' });
  const saveBtn = h('button', { class: 'btn reflect wide', onclick: async () => {
    const text = intent.value.trim();
    if (!text) { intent.focus(); return; }
    saveBtn.disabled = true;
    const today = todayISO();
    const cur = await getDay(today);
    const line = `Intenzione del mattino («${r.titolo}»): ${text}`;
    await saveText(today, cur?.text ? `${cur.text}\n\n${line}` : line);
    intent.value = '';
    saved.replaceChildren('Salvata nella pagina di oggi. ', h('a', { class: 'link', href: `#/giorno/${today}` }, 'Apri la pagina'));
    saveBtn.disabled = false;
    toast('Intenzione salvata');
  } }, 'Salva nella pagina di oggi');

  const screen = h('section', { class: 'screen reflection' },
    h('header', { class: 'topbar' },
      h('a', { class: 'iconbtn', href: '#/', 'aria-label': 'Torna al calendario' }, icon('back')),
      h('div', { class: 'daynav' },
        h('button', { class: 'iconbtn', 'aria-label': 'Riflessione precedente', onclick: () => go(at(-1), true) }, icon('prev')),
        h('button', { class: 'iconbtn', 'aria-label': 'Riflessione successiva', onclick: () => go(at(1), true) }, icon('next')))),
    h('div', { class: 'dayhead' },
      h('div', { class: 'eyebrow alt' }, `${isToday ? 'La riflessione di oggi' : `Riflessione ${k} di ${total}`} · ${r.tema}`),
      h('h1', { class: 'daytitle' }, r.titolo)),
    h('blockquote', { class: 'quote' }, h('p', {}, `“${r.testo}”`), h('cite', {}, r.fonte)),
    h('div', { class: 'todaybox' }, h('div', { class: 'eyebrow alt' }, 'Per oggi'), h('p', {}, r.oggi)),
    h('div', { class: 'block paper' },
      h('div', { class: 'blockhead' }, h('h2', {}, 'La tua intenzione per oggi')),
      h('p', { class: 'small muted' }, 'Riscrivi l\'insegnamento con parole tue, o decidi dove lo metterai in pratica.'),
      intent, saveBtn, saved),
    h('div', { class: 'block evening' },
      h('h2', {}, 'Questa sera'),
      h('p', { class: 'small muted' }, 'L\'esame della giornata di Seneca (Sull\'ira, III, 36):'),
      h('ul', {}, h('li', {}, 'Quale difetto ho curato oggi?'), h('li', {}, 'Quale debolezza ho affrontato?'), h('li', {}, 'In cosa sono stato migliore?'))),
    isToday ? null : h('a', { class: 'btn wide', href: '#/riflessione' }, 'Torna alla riflessione di oggi'),
  );
  onSwipe(screen, () => go(at(1), true), () => go(at(-1), true));
  return screen;
}

/* Visore a tutto schermo */
function openViewer(list, index, onDelete, onFirst) {
  let i = index;
  const img = h('img', { alt: '' });
  const counter = h('span', { class: 'small' });
  // "Metti per prima": la foto diventa la prima del giorno e la copertina nel calendario
  const firstBtn = h('button', { class: 'iconbtn light', 'aria-label': 'Metti come prima foto del giorno', onclick: async () => {
    const chosen = list[i];
    onFirst(chosen);                 // sposta la foto in testa alla lista condivisa
    await savePhotoOrder(list);
    i = 0; show(); toast('Ora è la prima foto del giorno');
  } }, icon('star'));
  const show = () => {
    img.src = blobURL(list[i].full); counter.textContent = `${i + 1} / ${list.length}`;
    firstBtn.hidden = i === 0;
  };
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
  const step = (d) => { if (list.length > 1) { i = (i + d + list.length) % list.length; show(); } };
  const onKey = (e) => { if (e.key === 'Escape') close(); if (e.key === 'ArrowLeft') step(-1); if (e.key === 'ArrowRight') step(1); };
  const overlay = h('div', { class: 'viewer', role: 'dialog', 'aria-label': 'Foto' },
    h('div', { class: 'viewer-bar' },
      h('button', { class: 'iconbtn light', 'aria-label': 'Chiudi', onclick: close }, icon('close')),
      counter,
      h('div', { class: 'viewer-actions' }, firstBtn,
      h('button', { class: 'iconbtn light', 'aria-label': 'Elimina foto', onclick: async () => {
        if (!confirm('Eliminare questa foto dal diario?')) return;
        const removed = list[i];
        await deletePhoto(removed.id);
        close(); onDelete(removed); toast('Foto eliminata');
      } }, icon('trash')))),
    img,
    list.length > 1 ? h('button', { class: 'viewer-nav left', 'aria-label': 'Foto precedente', onclick: () => step(-1) }, icon('prev')) : null,
    list.length > 1 ? h('button', { class: 'viewer-nav right', 'aria-label': 'Foto successiva', onclick: () => step(1) }, icon('next')) : null);
  let x0 = null;
  overlay.addEventListener('touchstart', (e) => { x0 = e.changedTouches[0].clientX; }, { passive: true });
  overlay.addEventListener('touchend', (e) => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 60) step(dx < 0 ? 1 : -1); x0 = null; }, { passive: true });
  document.addEventListener('keydown', onKey);
  document.body.append(overlay);
  show();
}

/* ---------- Foto: ridimensionamento ---------- */

async function decode(file) {
  try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image(); img.src = url; await img.decode(); return img;
    } finally { URL.revokeObjectURL(url); }
  }
}

function canvasBlob(canvas, q) {
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('toBlob'))), 'image/jpeg', q));
}

async function processImage(file) {
  const src = await decode(file);
  const w = src.width, hgt = src.height;

  const s = Math.min(1, FULL_MAX / Math.max(w, hgt));
  const c1 = document.createElement('canvas');
  c1.width = Math.round(w * s); c1.height = Math.round(hgt * s);
  c1.getContext('2d').drawImage(src, 0, 0, c1.width, c1.height);
  const full = await canvasBlob(c1, 0.82);

  const side = Math.min(w, hgt);
  const c2 = document.createElement('canvas');
  c2.width = c2.height = THUMB;
  c2.getContext('2d').drawImage(src, (w - side) / 2, (hgt - side) / 2, side, side, 0, 0, THUMB, THUMB);
  const thumb = await canvasBlob(c2, 0.75);

  src.close?.();
  return { full, thumb };
}

/* ---------- ZIP minimale (senza compressione: le JPEG sono già compresse) ---------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function makeZip(entries /* [{ name, blob }] */, onProgress) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (let k = 0; k < entries.length; k++) {
    const { name, blob } = entries[k];
    const nameBytes = enc.encode(name);
    const crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    const size = blob.size;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, size, true); lh.setUint32(22, size, true); lh.setUint16(26, nameBytes.length, true); lh.setUint16(28, 0, true);
    parts.push(lh.buffer, nameBytes, blob);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true); ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, size, true); ch.setUint32(24, size, true); ch.setUint16(28, nameBytes.length, true);
    ch.setUint32(42, offset, true);
    central.push(ch.buffer, nameBytes);
    offset += 30 + nameBytes.length + size;
    onProgress?.(k + 1, entries.length);
  }
  const cdSize = central.reduce((n, p) => n + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

/** Legge un file ZIP (senza compressione) a pezzi, senza caricarlo tutto in memoria */
async function readZip(file) {
  const tail = new DataView(await file.slice(Math.max(0, file.size - 22)).arrayBuffer());
  if (tail.getUint32(0, true) !== 0x06054b50) throw new Error('Non è un backup del diario valido.');
  const count = tail.getUint16(10, true), cdSize = tail.getUint32(12, true), cdOff = tail.getUint32(16, true);
  const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
  const dec = new TextDecoder();
  const out = new Map();
  let p = 0;
  for (let k = 0; k < count; k++) {
    if (cd.getUint32(p, true) !== 0x02014b50) throw new Error('Backup danneggiato.');
    if (cd.getUint16(p + 10, true) !== 0) throw new Error('Questo ZIP è compresso: usa un file creato dal diario.');
    const size = cd.getUint32(p + 20, true);
    const nl = cd.getUint16(p + 28, true), el = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true);
    const lho = cd.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nl));
    const lh = new DataView(await file.slice(lho, lho + 30).arrayBuffer());
    const start = lho + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
    out.set(name, file.slice(start, start + size));
    p += 46 + nl + el + cl;
  }
  return out;
}

/* ---------- Schermata: backup ---------- */

async function exportBackup(progress) {
  const { days, photos } = await tx(['days', 'photos'], 'readonly', (t) =>
    Promise.all([req(t.objectStore('days').getAll()), req(t.objectStore('photos').getAll())]).then(([days, photos]) => ({ days, photos })));
  // Nel backup le foto di ogni giorno sono in ordine: all'import la prima resta la prima
  photos.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : byOrder(a, b)));
  const meta = {
    app: 'diario-fotografico', version: 1, exported: new Date().toISOString(),
    days,
    photos: photos.map((p) => ({ file: `foto/${p.date}_${p.id}.jpg`, date: p.date, created: p.created, name: p.name || '' })),
  };
  const entries = [{ name: 'diario.json', blob: new Blob([JSON.stringify(meta, null, 1)], { type: 'application/json' }) }];
  photos.forEach((p, k) => entries.push({ name: meta.photos[k].file, blob: p.full }));
  const zip = await makeZip(entries, progress);
  return { zip, days: days.length, photos: photos.length };
}

async function importBackup(file, progress) {
  const files = await readZip(file);
  const metaBlob = files.get('diario.json');
  if (!metaBlob) throw new Error('Nel file manca diario.json: non sembra un backup del diario.');
  const meta = JSON.parse(await metaBlob.text());
  if (meta.app !== 'diario-fotografico') throw new Error('Non è un backup del diario.');

  let daysAdded = 0, photosAdded = 0;
  for (const d of meta.days) {
    if (!isValidISO(d.date) || typeof d.text !== 'string') continue;
    const cur = await getDay(d.date);
    const g = Array.isArray(d.grateful) ? d.grateful.filter((x) => typeof x === 'string') : [];
    if (!cur) { await saveDay(d.date, { text: d.text, grateful: g }); daysAdded++; continue; }
    let changed = false;
    if (cur.text.trim() !== d.text.trim() && !cur.text.includes(d.text.trim())) {
      await saveText(d.date, `${cur.text}\n\n— dal backup —\n${d.text}`); changed = true;
    }
    const mine = (cur.grateful || []).filter((x) => x.trim());
    const extra = g.filter((x) => x.trim() && !mine.includes(x));
    if (extra.length) { await saveDay(d.date, { grateful: [...mine, ...extra] }); changed = true; }
    if (changed) daysAdded++;
  }
  for (let k = 0; k < meta.photos.length; k++) {
    const p = meta.photos[k];
    progress?.(k + 1, meta.photos.length);
    const blob = files.get(p.file);
    if (!blob || !isValidISO(p.date)) continue;
    const existing = await getPhotos(p.date);
    if (existing.some((e) => e.created === p.created)) continue;     // già presente
    const { thumb } = await processImage(blob);
    await addPhoto({ date: p.date, full: new Blob([blob], { type: 'image/jpeg' }), thumb, created: p.created, name: p.name || '' });
    photosAdded++;
  }
  return { daysAdded, photosAdded };
}

const mb = (n) => (n / 1024 / 1024).toLocaleString('it-IT', { maximumFractionDigits: 1 }) + ' MB';

async function renderBackup() {
  const info = h('div', { class: 'stats' });
  const fillInfo = async () => {
    const [nDays, nPhotos] = await tx(['days', 'photos'], 'readonly', (t) =>
      Promise.all([req(t.objectStore('days').count()), req(t.objectStore('photos').count())]));
    const est = await navigator.storage?.estimate?.().catch(() => null);
    const persisted = await navigator.storage?.persisted?.().catch(() => false);
    info.replaceChildren(
      h('div', {}, h('strong', {}, nDays), h('span', {}, 'pagine scritte')),
      h('div', {}, h('strong', {}, nPhotos), h('span', {}, 'foto')),
      h('div', {}, h('strong', {}, est ? mb(est.usage) : '—'), h('span', {}, 'spazio usato')),
      h('p', { class: 'small muted full' }, persisted
        ? '✓ Memoria protetta: Chrome non cancellerà il diario per fare spazio.'
        : 'Memoria non ancora protetta: installa l\'app sulla schermata Home e fai backup regolari.'));
  };
  fillInfo();

  const msg = h('p', { class: 'small', role: 'status' });
  let lastZip = null;
  const fileName = () => `diario-backup-${todayISO()}.zip`;

  const shareBtn = h('button', { class: 'btn', hidden: true, onclick: async () => {
    const f = new File([lastZip], fileName(), { type: 'application/zip' });
    pickingFiles = true;
    try { await navigator.share({ files: [f], title: 'Backup del diario' }); } catch (e) { if (e.name !== 'AbortError') toast('Condivisione non riuscita'); }
  } }, 'Condividi (Drive, email…)');

  const exportBtn = h('button', { class: 'btn primary wide', onclick: async () => {
    exportBtn.disabled = true;
    try {
      const { zip, days, photos } = await exportBackup((a, b) => { msg.textContent = `Preparo il backup… ${a}/${b}`; });
      lastZip = zip;
      const a = h('a', { href: URL.createObjectURL(zip), download: fileName() });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      msg.textContent = `Backup pronto: ${days} pagine, ${photos} foto (${mb(zip.size)}). Lo trovi nei Download.`;
      const f = new File([zip], fileName(), { type: 'application/zip' });
      shareBtn.hidden = !(navigator.canShare && navigator.canShare({ files: [f] }));
    } catch (e) { console.error(e); msg.textContent = 'Backup non riuscito: ' + e.message; }
    exportBtn.disabled = false;
  } }, 'Crea backup');

  const importInput = h('input', { type: 'file', accept: '.zip,application/zip', hidden: true, onchange: async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    if (!confirm('Importare questo backup? Le pagine e le foto già presenti restano: si aggiungono solo quelle mancanti.')) return;
    try {
      const r = await importBackup(file, (a, b) => { msg.textContent = `Importo le foto… ${a}/${b}`; });
      msg.textContent = `Import completato: ${r.daysAdded} pagine e ${r.photosAdded} foto aggiunte.`;
      fillInfo();
    } catch (err) { console.error(err); msg.textContent = 'Import non riuscito: ' + err.message; }
  } });

  return h('section', { class: 'screen backup' },
    h('header', { class: 'topbar' },
      h('a', { class: 'iconbtn', href: '#/', 'aria-label': 'Torna al calendario' }, icon('back')),
      h('h1', { class: 'brand small' }, 'Impostazioni')),
    info,
    h('div', { class: 'block' },
      h('h2', {}, 'Blocco con PIN'),
      h('p', { class: 'muted' }, pinConfig()
        ? '✓ Attivo: il diario chiede il PIN quando lo apri e dopo 1 minuto passato in un\'altra app.'
        : 'Chiede un PIN di 4–6 cifre ogni volta che apri il diario.'),
      pinConfig()
        ? h('div', { class: 'row' }, h('a', { class: 'btn', href: '#/pin' }, 'Cambia PIN'), h('a', { class: 'btn', href: '#/pin/rimuovi' }, 'Rimuovi PIN'))
        : h('a', { class: 'btn wide', href: '#/pin' }, 'Imposta un PIN')),
    h('div', { class: 'block' },
      h('h2', {}, 'Salva una copia'),
      h('p', { class: 'muted' }, 'Il diario vive solo su questo telefono. Ogni tanto crea un backup e salvalo su Drive o sul PC: se cancelli i dati di Chrome o cambi telefono, lo potrai reimportare.'),
      exportBtn, shareBtn, msg),
    h('div', { class: 'block' },
      h('h2', {}, 'Ripristina'),
      h('p', { class: 'muted' }, 'Scegli un file di backup del diario. Non cancella nulla: aggiunge solo ciò che manca.'),
      h('button', { class: 'btn wide', onclick: () => { pickingFiles = true; importInput.click(); } }, 'Importa un backup'),
      importInput),
  );
}

/* ---------- Blocco con PIN ----------
   Il PIN non viene mai salvato: si salva solo un'impronta (PBKDF2-SHA256 con sale casuale). */

const PIN_KEY = 'diario-pin';
const FAIL_KEY = 'diario-pin-fails';
const LOCK_AFTER = 60 * 1000;          // si richiude dopo 1 minuto in background
let unlocked = false;
let hiddenAt = null;
let pickingFiles = false;              // fotocamera/galleria aperte: non bloccare al ritorno

const b64e = (u8) => btoa(String.fromCharCode(...u8));
const b64d = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function pinConfig() { try { return JSON.parse(localStorage.getItem(PIN_KEY)); } catch { return null; } }
function fails() { try { return JSON.parse(localStorage.getItem(FAIL_KEY)) || { count: 0, until: 0 }; } catch { return { count: 0, until: 0 }; } }

async function derive(pin, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return b64e(new Uint8Array(bits));
}
async function setPin(pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iter = 200000;
  const hash = await derive(pin, salt, iter);
  localStorage.setItem(PIN_KEY, JSON.stringify({ v: 1, salt: b64e(salt), iter, hash, len: pin.length }));
  localStorage.removeItem(FAIL_KEY);
}
async function checkPin(pin) {
  const c = pinConfig();
  if (!c) return true;
  return (await derive(pin, b64d(c.salt), c.iter)) === c.hash;
}

/** Tastierino numerico. fixedLen: invia da solo a quella lunghezza; altrimenti 4–6 cifre + OK.
    onSubmit(pin) restituisce un messaggio d'errore oppure niente. */
function pinPad({ fixedLen = null, onSubmit }) {
  let value = '', busy = false;
  const dots = h('div', { class: 'pin-dots', 'aria-hidden': 'true' });
  const msg = h('p', { class: 'pin-msg', role: 'alert' });
  const okBtn = fixedLen ? null : h('button', { class: 'key ok', onclick: () => submit() }, 'OK');
  const draw = () => {
    const n = fixedLen || Math.max(4, value.length);
    dots.replaceChildren(...Array.from({ length: n }, (_, i) => h('span', { class: i < value.length ? 'on' : '' })));
    if (okBtn) okBtn.disabled = value.length < 4;
  };
  const submit = async () => {
    if (busy || value.length < 4) return;
    busy = true;
    const err = await onSubmit(value);
    busy = false;
    if (err) {
      msg.textContent = err; value = ''; draw();
      dots.classList.remove('shake'); void dots.offsetWidth; dots.classList.add('shake');
      navigator.vibrate?.(120);
    }
  };
  const press = (d) => {
    if (busy || value.length >= 6) return;
    msg.textContent = ''; value += d; draw();
    if (fixedLen && value.length === fixedLen) setTimeout(submit, 120);
  };
  const del = () => { if (!busy) { value = value.slice(0, -1); draw(); } };
  const key = (d) => h('button', { class: 'key', onclick: () => press(d) }, d);
  const root = h('div', { class: 'pinpad' }, dots, msg,
    h('div', { class: 'keypad' },
      ...'123456789'.split('').map(key),
      okBtn || h('span'),
      key('0'),
      h('button', { class: 'key fn', 'aria-label': 'Cancella cifra', onclick: del }, '⌫')));
  const onKey = (e) => {
    if (!root.isConnected) return document.removeEventListener('keydown', onKey);
    if (/^\d$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') del();
    else if (e.key === 'Enter') submit();
  };
  document.addEventListener('keydown', onKey);
  leaveHooks.push(() => document.removeEventListener('keydown', onKey));
  draw();
  return root;
}

function renderLock() {
  const c = pinConfig();
  return h('section', { class: 'screen lock' },
    h('div', { class: 'lock-head' },
      h('img', { src: 'icons/icon-192.png', alt: '', class: 'lock-logo' }),
      h('h1', { class: 'brand' }, 'Diario'),
      h('p', { class: 'muted' }, 'Inserisci il PIN')),
    pinPad({ fixedLen: c.len, onSubmit: async (pin) => {
      const f = fails();
      if (f.until > Date.now()) return `Troppi tentativi: riprova tra ${Math.ceil((f.until - Date.now()) / 1000)} secondi.`;
      if (await checkPin(pin)) { localStorage.removeItem(FAIL_KEY); unlocked = true; route(); return; }
      const count = f.count + 1;
      const until = count >= 5 ? Date.now() + 30000 * (count - 4) : 0;   // 30s, 60s, 90s…
      localStorage.setItem(FAIL_KEY, JSON.stringify({ count, until }));
      return until ? `PIN errato. Riprova tra ${Math.round((until - Date.now()) / 1000)} secondi.` : 'PIN errato';
    } }),
    h('button', { class: 'linkbtn', onclick: forgotPin }, 'PIN dimenticato?'));
}

async function forgotPin() {
  if (!confirm('Il PIN non si può recuperare.\n\nL\'unico modo per rientrare è CANCELLARE tutto il diario su questo telefono (pagine e foto). Se hai un backup, dopo potrai reimportarlo.\n\nContinuare?')) return;
  const word = prompt('Per confermare la cancellazione scrivi CANCELLA');
  if ((word || '').trim().toUpperCase() !== 'CANCELLA') return;
  const d = await db(); d.close(); dbPromise = null;
  await new Promise((res, rej) => { const r = indexedDB.deleteDatabase(DB_NAME); r.onsuccess = res; r.onblocked = res; r.onerror = () => rej(r.error); });
  localStorage.removeItem(PIN_KEY); localStorage.removeItem(FAIL_KEY);
  unlocked = true;
  toast('Diario cancellato');
  if (location.hash && location.hash !== '#/') go('#/', true); else route();
}

function renderPinSetup(mode) {
  const current = pinConfig();
  const body = h('div', { class: 'pin-body' });
  const title = mode === 'remove' ? 'Rimuovi PIN' : current ? 'Cambia PIN' : 'Imposta un PIN';
  const step = (text, pad) => body.replaceChildren(h('p', { class: 'pin-title' }, text), pad);
  let first = '';

  const askNew = () => step('Scegli un PIN di 4–6 cifre', pinPad({ onSubmit: (pin) => { first = pin; askConfirm(); } }));
  const askConfirm = () => step('Ripeti il PIN per conferma', pinPad({ fixedLen: first.length, onSubmit: async (pin) => {
    if (pin !== first) { setTimeout(askNew, 1100); return 'I due PIN non coincidono: ricomincia.'; }
    await setPin(pin); unlocked = true;
    toast(current ? 'PIN cambiato' : 'PIN attivato'); go('#/backup', true);
  } }));
  const askCurrent = (next) => step('Inserisci il PIN attuale', pinPad({ fixedLen: current.len, onSubmit: async (pin) => {
    if (!(await checkPin(pin))) return 'PIN errato';
    next();
  } }));

  if (mode === 'remove') {
    if (!current) { setTimeout(() => go('#/backup', true)); }
    else askCurrent(() => { localStorage.removeItem(PIN_KEY); localStorage.removeItem(FAIL_KEY); toast('PIN rimosso'); go('#/backup', true); });
  } else if (current) askCurrent(askNew);
  else askNew();

  return h('section', { class: 'screen lock' },
    h('header', { class: 'topbar' },
      h('a', { class: 'iconbtn', href: '#/backup', 'aria-label': 'Annulla' }, icon('back')),
      h('h1', { class: 'brand small' }, title)),
    body);
}

/* ---------- Avvio ---------- */

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
  const away = hiddenAt ? Date.now() - hiddenAt : 0;
  hiddenAt = null;
  if (pickingFiles) { pickingFiles = false; return; }
  if (pinConfig() && unlocked && away > LOCK_AFTER) { unlocked = false; route(); }
});

window.addEventListener('hashchange', route);
route();

// Chiede a Chrome di non cancellare mai i dati per liberare spazio
navigator.storage?.persist?.().catch(() => {});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(console.error));
}
