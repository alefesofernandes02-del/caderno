'use strict';
/* =====================================================================
   Caderno Digital — PWA (Vanilla JS)
   Tinta de baixa latência · Rejeição de palma · Arrumar Letra
   PDF (pdf.js / pdf-lib) · IndexedDB offline · Google Drive v3
   ===================================================================== */

/* ---------- CONFIGURAÇÃO ---------- */
// Um ID para testes no computador (localhost) e outro para o site publicado (GitHub Pages)
const CLIENT_ID = /^(localhost|127\.0\.0\.1)$/.test(location.hostname)
  ? '818968470372-7g3he2dl3pffh57u09pkcm023f80ihle.apps.googleusercontent.com'
  : '818968470372-mht720rfd5h4feu4a8i87onuj4j99klh.apps.googleusercontent.com';
const DRIVE_FOLDER = 'Meu_Caderno_Digital';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
const PDFLIB_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js';

/* Geometria lógica da página (independente da tela) */
const PAGE_W = 1000, A4_H = 1414;
const LINE = 44, MARGIN_TOP = 132, MARGIN_LEFT = 96, GRID = 40;

/* ---------- Utilidades ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r1 = v => Math.round(v * 10) / 10;
const r2 = v => Math.round(v * 100) / 100;
const median = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

function toast(msg, ms = 2200) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

/* =====================================================================
   1. ARMAZENAMENTO — IndexedDB (100% offline)
   ===================================================================== */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('caderno-digital', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('docs', { keyPath: 'id' });
        d.createObjectStore('pages', { keyPath: ['docId', 'index'] }).createIndex('byDoc', 'docId');
        d.createObjectStore('files', { keyPath: 'docId' });
        d.createObjectStore('kv');
      };
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  _p(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
  store(s, m = 'readonly') { return this.db.transaction(s, m).objectStore(s); },
  get(s, k) { return this._p(this.store(s).get(k)); },
  put(s, v, k) { return this._p(this.store(s, 'readwrite').put(v, k)); },
  del(s, k) { return this._p(this.store(s, 'readwrite').delete(k)); },
  all(s) { return this._p(this.store(s).getAll()); },
  pagesOf(id) { return this._p(this.store('pages').index('byDoc').getAll(id)); },
  deleteDoc(id) {
    return new Promise(res => {
      const t = this.db.transaction(['docs', 'pages', 'files'], 'readwrite');
      t.objectStore('docs').delete(id); t.objectStore('files').delete(id);
      const ps = t.objectStore('pages');
      ps.index('byDoc').openKeyCursor(IDBKeyRange.only(id)).onsuccess = e => {
        const c = e.target.result; if (c) { ps.delete(c.primaryKey); c.continue(); }
      };
      t.oncomplete = res;
    });
  },
  async replacePages(id, pages) {
    await new Promise(res => {
      const t = this.db.transaction('pages', 'readwrite'); const ps = t.objectStore('pages');
      ps.index('byDoc').openKeyCursor(IDBKeyRange.only(id)).onsuccess = e => {
        const c = e.target.result;
        if (c) { ps.delete(c.primaryKey); c.continue(); } else pages.forEach(p => ps.put({ ...p, docId: id }));
      };
      t.oncomplete = res;
    });
  }
};

/* =====================================================================
   2. ESTADO
   ===================================================================== */
const SETTINGS_DEF = { palmRadius: 14, smoothing: 35, fingerPan: true, autoAdvance: true, autoSync: true };
const S = {
  settings: { ...SETTINGS_DEF, ...JSON.parse(localStorage.getItem('cd-settings') || '{}') },
  theme: localStorage.getItem('cd-theme') || 'light',
  filter: 'all',
  docs: [], doc: null, page: null, pageIndex: 0,
  tool: 'pen',
  colors: { pen: 'ink', highlighter: '#ffd60a' },
  sizes: { pen: 2.6, highlighter: 16, eraser: 20 },
  zoom: 1, k: 1, dpr: 1,
  bg: null, bgTok: 0, bgCache: new Map(), pdf: null, pdfDocId: null,
  hist: new Map(),
  lock: null, lockT: 0, penSeen: false,
  dirty: false
};
const saveSettings = () => localStorage.setItem('cd-settings', JSON.stringify(S.settings));

const PALETTES = {
  pen: ['ink', '#2f6bff', '#e5484d', '#30a46c', '#f76b15', '#8e4ec6'],
  highlighter: ['#ffd60a', '#5ce1e6', '#ff8fab', '#9ef01a', '#c77dff', '#ffb703']
};
const SIZES = { pen: [1.6, 2.6, 4.2], highlighter: [10, 16, 26], eraser: [10, 20, 40] };
const COVERS = ['#1d1d1f', '#3a5a40', '#2f6bff', '#c2410c', '#7c3aed', '#be185d', '#0f766e', '#a16207'];
const PAPER = { light: '#ffffff', cream: '#fbf6e9', dark: '#2a2a2e' };

/* "ink" = tinta adaptativa: preta no papel claro, branca no papel grafite */
const inkColor = (c, theme = S.theme) => c === 'ink' ? (theme === 'dark' ? '#ececf1' : '#1d1d1f') : c;

/* =====================================================================
   3. RENDERIZAÇÃO DE TRAÇOS (Bézier quadrática por pontos médios)
   Ponto = [x, y, largura] em unidades lógicas da página.
   ===================================================================== */
function drawStroke(ctx, s, theme = S.theme) {
  const p = s.pts, n = p.length; if (!n) return;
  ctx.strokeStyle = ctx.fillStyle = inkColor(s.color, theme);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';

  if (s.tool === 'highlighter') {
    ctx.save(); ctx.globalAlpha = theme === 'dark' ? .42 : .34;
    if (theme !== 'dark') ctx.globalCompositeOperation = 'multiply';
    ctx.lineWidth = s.size; ctx.lineCap = 'butt';
    ctx.beginPath(); ctx.moveTo(p[0][0], p[0][1]);
    for (let i = 1; i < n - 1; i++) {
      ctx.quadraticCurveTo(p[i][0], p[i][1], (p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2);
    }
    ctx.lineTo(p[n - 1][0], p[n - 1][1]); ctx.stroke(); ctx.restore();
    return;
  }
  if (n < 3) { // ponto
    ctx.beginPath(); ctx.arc(p[0][0], p[0][1], p[0][2] / 2, 0, Math.PI * 2); ctx.fill();
    if (n === 2) { ctx.lineWidth = p[1][2]; ctx.beginPath(); ctx.moveTo(p[0][0], p[0][1]); ctx.lineTo(p[1][0], p[1][1]); ctx.stroke(); }
    return;
  }
  let x0 = p[0][0], y0 = p[0][1];
  for (let i = 1; i < n - 1; i++) {
    const mx = (p[i][0] + p[i + 1][0]) / 2, my = (p[i][1] + p[i + 1][1]) / 2;
    ctx.lineWidth = p[i][2];
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.quadraticCurveTo(p[i][0], p[i][1], mx, my); ctx.stroke();
    x0 = mx; y0 = my;
  }
  ctx.lineWidth = p[n - 1][2];
  ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(p[n - 1][0], p[n - 1][1]); ctx.stroke();
}

function bbox(s) {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const p of s.pts) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
  const m = (s.tool === 'highlighter' ? s.size : s.size * 1.4) / 2;
  return { x0: x0 - m, y0: y0 - m, x1: x1 + m, y1: y1 + m };
}

/* Papel: pauta / quadriculado / pontilhado / liso */
function drawPaper(ctx, w, h, paper, theme) {
  ctx.fillStyle = PAPER[theme] || '#fff'; ctx.fillRect(0, 0, w, h);
  const dark = theme === 'dark';
  const line = dark ? 'rgba(255,255,255,.10)' : 'rgba(70,110,190,.22)';
  ctx.strokeStyle = line; ctx.fillStyle = line; ctx.lineWidth = 1.1;
  if (paper === 'lined') {
    ctx.beginPath();
    for (let y = MARGIN_TOP; y < h - 30; y += LINE) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
    ctx.stroke();
    ctx.strokeStyle = dark ? 'rgba(255,120,120,.18)' : 'rgba(229,72,77,.28)';
    ctx.beginPath(); ctx.moveTo(MARGIN_LEFT - 16, 0); ctx.lineTo(MARGIN_LEFT - 16, h); ctx.stroke();
  } else if (paper === 'grid') {
    ctx.lineWidth = .8; ctx.beginPath();
    for (let x = GRID; x < w; x += GRID) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
    for (let y = GRID; y < h; y += GRID) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
    ctx.stroke();
  } else if (paper === 'dots') {
    for (let x = GRID; x < w; x += GRID) for (let y = GRID; y < h; y += GRID) {
      ctx.beginPath(); ctx.arc(x, y, 1.6, 0, 7); ctx.fill();
    }
  }
}

/* =====================================================================
   4. EDITOR — camadas de canvas
   cStatic: papel/PDF + traços confirmados   cActive: traço ao vivo
   ===================================================================== */
const cS = $('#cStatic'), cA = $('#cActive');
const sctx = cS.getContext('2d', { alpha: false });
const actx = cA.getContext('2d', { desynchronized: true, alpha: true });
const stage = $('#stage'), wrap = $('#pageWrap');

function pageH(i) {
  if (S.doc.type === 'pdf') return S.doc.sizes[i] || A4_H;
  return A4_H;
}

function layout() {
  if (!S.page) return;
  const avail = stage.clientWidth - 32;
  const cssW = Math.round(Math.min(avail, 1100) * S.zoom);
  const cssH = Math.round(cssW * S.page.h / S.page.w);
  let dpr = Math.min(window.devicePixelRatio || 1, 3);
  const MAX = 16e6; // limite de pixels do canvas
  if (cssW * cssH * dpr * dpr > MAX) dpr = Math.sqrt(MAX / (cssW * cssH));
  S.k = cssW / S.page.w; S.dpr = dpr;
  wrap.style.width = cssW + 'px'; wrap.style.height = cssH + 'px';
  for (const c of [cS, cA]) {
    c.width = Math.round(cssW * dpr); c.height = Math.round(cssH * dpr);
    c.style.width = cssW + 'px'; c.style.height = cssH + 'px';
  }
  actx.setTransform(S.k * dpr, 0, 0, S.k * dpr, 0, 0);
  ZB.placeFrame();
}

function renderStatic() {
  if (!S.page) return;
  sctx.setTransform(1, 0, 0, 1, 0, 0);
  if (S.bg) sctx.drawImage(S.bg, 0, 0, cS.width, cS.height);
  else { sctx.fillStyle = S.doc.type === 'pdf' ? '#fff' : PAPER[S.theme]; sctx.fillRect(0, 0, cS.width, cS.height); }
  sctx.setTransform(S.k * S.dpr, 0, 0, S.k * S.dpr, 0, 0);
  const th = S.doc.type === 'pdf' ? 'light' : S.theme; // PDF é sempre papel branco
  for (const s of S.page.strokes) drawStroke(sctx, s, th);
  ZB.refresh();
}
const strokeTheme = () => (S.doc && S.doc.type === 'pdf') ? 'light' : S.theme;

/* Fundo: papel (caderno) ou página PDF renderizada sob demanda */
const paperCache = new Map();
function notebookBg() {
  const key = `${S.doc.paper}|${S.theme}|${cS.width}x${cS.height}`;
  if (paperCache.has(key)) return paperCache.get(key);
  const c = document.createElement('canvas'); c.width = cS.width; c.height = cS.height;
  const x = c.getContext('2d'); const k = c.width / S.page.w;
  x.setTransform(k, 0, 0, k, 0, 0); drawPaper(x, S.page.w, S.page.h, S.doc.paper, S.theme);
  paperCache.clear(); paperCache.set(key, c);
  return c;
}

async function getPdf() {
  if (S.pdf && S.pdfDocId === S.doc.id) return S.pdf;
  const f = await DB.get('files', S.doc.id);
  if (!f) throw new Error('Arquivo PDF não encontrado neste aparelho.');
  S.pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await f.blob.arrayBuffer()) }).promise;
  S.pdfDocId = S.doc.id; S.bgCache.clear();
  return S.pdf;
}

async function pdfBg(i, pxW) {
  const key = `${S.doc.id}:${i}@${pxW}`;
  if (S.bgCache.has(key)) return S.bgCache.get(key);
  const pdf = await getPdf();
  const pg = await pdf.getPage(i + 1);
  const base = pg.getViewport({ scale: 1 });
  const vp = pg.getViewport({ scale: pxW / base.width });
  const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  const x = c.getContext('2d', { alpha: false }); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  await pg.render({ canvasContext: x, viewport: vp }).promise;
  S.bgCache.set(key, c);
  while (S.bgCache.size > 4) S.bgCache.delete(S.bgCache.keys().next().value);
  return c;
}

async function loadBg() {
  if (S.doc.type !== 'pdf') { S.bg = notebookBg(); return; }
  const tok = ++S.bgTok, i = S.pageIndex, w = cS.width;
  const cached = S.bgCache.get(`${S.doc.id}:${i}@${w}`);
  S.bg = cached || null;
  if (cached) return;
  try {
    const bg = await pdfBg(i, w);
    if (tok === S.bgTok) { S.bg = bg; renderStatic(); }
    // pré-carrega a próxima página (importação página por página)
    if (i + 1 < S.doc.pageCount) setTimeout(() => pdfBg(i + 1, w).catch(() => {}), 250);
  } catch (e) { toast(e.message); }
}

async function openPage(i) {
  await flushSave();
  i = clamp(i, 0, S.doc.pageCount - 1);
  S.pageIndex = i; S.doc.lastPage = i;
  const rec = await DB.get('pages', [S.doc.id, i]);
  S.page = rec || { docId: S.doc.id, index: i, w: PAGE_W, h: pageH(i), strokes: [] };
  S.page.strokes.forEach(s => { if (!s.bb) s.bb = bbox(s); });
  layout();
  await loadBg();
  renderStatic();
  $('#pageLabel').textContent = `${i + 1} / ${S.doc.pageCount}`;
  stage.scrollTop = 0;
  updateUndoBtns();
}

/* =====================================================================
   5. MOTOR DE TINTA — sem pressão, largura pela velocidade
   ===================================================================== */
const mainSurf = {
  canvas: cA, ctx: actx, rect: null,
  toLogical(e) { return [(e.clientX - this.rect.left) / S.k, (e.clientY - this.rect.top) / S.k]; },
  clear() { this.ctx.save(); this.ctx.setTransform(1, 0, 0, 1, 0, 0); this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height); this.ctx.restore(); }
};

const Ink = {
  cur: null, surf: null, erased: null,
  begin(e, surf) {
    this.surf = surf;
    const [x, y] = surf.toLogical(e);
    const tool = S.tool, size = S.sizes[tool];
    this.f = { x, y }; this.t = e.timeStamp; this.w = size * .9;
    if (tool === 'eraser') { this.cur = { tool }; this.erased = []; this.eraseAt(x, y); return; }
    this.cur = { tool, color: S.colors[tool], size, pts: [[r1(x), r1(y), r2(this.w)]] };
    // feedback imediato no primeiro contato (toque levíssimo já marca)
    if (tool === 'pen') {
      const c = surf.ctx; c.fillStyle = inkColor(this.cur.color, strokeTheme());
      c.beginPath(); c.arc(x, y, this.w / 2, 0, 7); c.fill();
    }
  },
  move(e) {
    if (!this.cur) return;
    let evs = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
    if (!evs || !evs.length) evs = [e];
    for (const ev of evs) this.add(ev);
  },
  add(ev) {
    const [x, y] = this.surf.toLogical(ev);
    if (this.cur.tool === 'eraser') return this.eraseAt(x, y);
    // estabilizador (filtro exponencial) — e.pressure é ignorado de propósito
    const a = 1 - S.settings.smoothing / 100;
    const fx = this.f.x + (x - this.f.x) * a, fy = this.f.y + (y - this.f.y) * a;
    const pts = this.cur.pts, last = pts[pts.length - 1];
    const d = Math.hypot(fx - last[0], fy - last[1]);
    if (d < .5) return;
    const dt = Math.max(1, ev.timeStamp - this.t); this.t = ev.timeStamp;
    let w = this.cur.size;
    if (this.cur.tool === 'pen') {
      const v = d / dt; // unidades lógicas por ms
      const target = this.cur.size * clamp(1.28 - v * .3, .5, 1.28);
      this.w += (target - this.w) * .28; w = this.w;
    }
    this.f = { x: fx, y: fy };
    pts.push([r1(fx), r1(fy), r2(w)]);
    this.drawLive();
  },
  drawLive() {
    const c = this.surf.ctx, s = this.cur, p = s.pts, n = p.length;
    if (s.tool === 'highlighter') { this.surf.clear(); drawStroke(c, s, strokeTheme()); return; }
    if (n < 3) return;
    const A = p[n - 3], B = p[n - 2], C = p[n - 1];
    const sx = n === 3 ? A[0] : (A[0] + B[0]) / 2, sy = n === 3 ? A[1] : (A[1] + B[1]) / 2;
    c.strokeStyle = inkColor(s.color, strokeTheme()); c.lineCap = 'round'; c.lineWidth = B[2];
    c.beginPath(); c.moveTo(sx, sy); c.quadraticCurveTo(B[0], B[1], (B[0] + C[0]) / 2, (B[1] + C[1]) / 2); c.stroke();
  },
  eraseAt(x, y) {
    const r = S.sizes.eraser / 2, st = S.page.strokes; let hit = false;
    for (let i = st.length - 1; i >= 0; i--) {
      const s = st[i], b = s.bb;
      if (x < b.x0 - r || x > b.x1 + r || y < b.y0 - r || y > b.y1 + r) continue;
      const rr = r + (s.tool === 'highlighter' ? s.size / 2 : 2);
      if (s.pts.some(p => (p[0] - x) ** 2 + (p[1] - y) ** 2 < rr * rr)) { st.splice(i, 1); this.erased.push({ i, s }); hit = true; }
    }
    // cursor da borracha
    const c = this.surf.ctx; this.surf.clear();
    c.strokeStyle = 'rgba(128,128,128,.7)'; c.lineWidth = 1.2 / S.k;
    c.beginPath(); c.arc(x, y, r, 0, 7); c.stroke();
    if (hit) requestAnimationFrame(renderStatic);
  },
  end() {
    const s = this.cur; this.cur = null;
    if (!s) return;
    this.surf.clear();
    if (s.tool === 'eraser') {
      if (this.erased.length) { pushHist({ t: 'erase', items: this.erased }); renderStatic(); save(); }
      return;
    }
    s.bb = bbox(s);
    S.page.strokes.push(s);
    pushHist({ t: 'add', s });
    // desenha só o novo traço na camada estática (sem redesenhar tudo)
    sctx.setTransform(S.k * S.dpr, 0, 0, S.k * S.dpr, 0, 0);
    drawStroke(sctx, s, strokeTheme());
    ZB.refresh();
    if (this.surf === ZB.surf) ZB.maybeAdvance(s);
    save();
  },
  cancel() { this.cur = null; if (this.surf) this.surf.clear(); }
};

/* =====================================================================
   6. REJEIÇÃO DE PALMA + entrada de ponteiro
   ===================================================================== */
const isPalm = e => e.pointerType === 'touch' &&
  ((e.width || 0) / 2 > S.settings.palmRadius || (e.height || 0) / 2 > S.settings.palmRadius);

let pan = null;
function startPan(e, el) {
  pan = { id: e.pointerId, x: e.clientX, y: e.clientY, l: stage.scrollLeft, t: stage.scrollTop };
  el.setPointerCapture(e.pointerId);
}

function bindSurface(el, surf) {
  el.addEventListener('pointerdown', e => {
    if (e.button > 0) return;
    e.preventDefault();
    if (e.pointerType === 'pen') S.penSeen = true;
    const fingerOnly = e.pointerType === 'touch' && S.penSeen && S.settings.fingerPan;
    if (S.tool === 'hand' || fingerOnly) { if (surf === mainSurf && !pan) startPan(e, el); return; }
    if (isPalm(e)) return;                  // contato largo = palma
    if (S.lock !== null) return;            // trava no primeiro toque
    S.lock = e.pointerId; S.lockT = e.timeStamp;
    try { el.setPointerCapture(e.pointerId); } catch { }
    surf.rect = el.getBoundingClientRect();
    Ink.begin(e, surf);
  }, { passive: false });

  el.addEventListener('pointermove', e => {
    if (pan && e.pointerId === pan.id) {
      stage.scrollLeft = pan.l - (e.clientX - pan.x); stage.scrollTop = pan.t - (e.clientY - pan.y); return;
    }
    if (e.pointerId !== S.lock) return;
    // palma que começou pequena e "abriu" logo no início → descarta
    if (isPalm(e) && e.timeStamp - S.lockT < 150) { Ink.cancel(); S.lock = null; return; }
    Ink.move(e);
  }, { passive: true });

  const up = e => {
    if (pan && e.pointerId === pan.id) { pan = null; return; }
    if (e.pointerId !== S.lock) return;
    S.lock = null; Ink.end();
  };
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('lostpointercapture', up);
  el.addEventListener('contextmenu', e => e.preventDefault());
}
bindSurface(cA, mainSurf);

/* ---------- Escudo de Palma (arrastável) ---------- */
const shield = $('#shield');
(() => {
  const h = localStorage.getItem('cd-shield-h'); if (h) document.documentElement.style.setProperty('--shield-h', h);
  const grip = $('#shieldGrip'); let drag = null;
  grip.addEventListener('pointerdown', e => { drag = e.pointerId; grip.setPointerCapture(e.pointerId); });
  grip.addEventListener('pointermove', e => {
    if (drag !== e.pointerId) return;
    const hpx = clamp(window.innerHeight - e.clientY, 60, window.innerHeight * .75);
    document.documentElement.style.setProperty('--shield-h', hpx + 'px'); ZB.position();
  });
  grip.addEventListener('pointerup', () => { drag = null; localStorage.setItem('cd-shield-h', getComputedStyle(document.documentElement).getPropertyValue('--shield-h').trim()); });
  // o escudo engole qualquer contato (palma apoiada)
  for (const ev of ['pointerdown', 'pointermove', 'touchstart']) shield.addEventListener(ev, e => { if (!e.target.closest('.grip')) e.preventDefault(); }, { passive: false });
})();
function setShield(on) {
  shield.hidden = !on; $('#btnShield').classList.toggle('on', on);
  localStorage.setItem('cd-shield', on ? '1' : ''); ZB.position();
}

/* =====================================================================
   7. CAIXA DE ESCRITA AMPLIADA (Zoom Box)
   ===================================================================== */
const zS = $('#zStatic'), zA = $('#zActive');
const zsctx = zS.getContext('2d', { alpha: false });
const zactx = zA.getContext('2d', { desynchronized: true, alpha: true });
const ZB = {
  on: false, k: 1, frame: { x: MARGIN_LEFT - 8, y: MARGIN_TOP - LINE * 1.55, w: 360, h: LINE * 2.1 },
  surf: {
    canvas: zA, ctx: zactx, rect: null,
    toLogical(e) { return [ZB.frame.x + (e.clientX - this.rect.left) / ZB.k, ZB.frame.y + (e.clientY - this.rect.top) / ZB.k]; },
    clear() { zactx.save(); zactx.setTransform(1, 0, 0, 1, 0, 0); zactx.clearRect(0, 0, zA.width, zA.height); zactx.restore(); }
  },
  toggle(force) {
    this.on = force ?? !this.on;
    $('#zoomBox').hidden = !this.on; $('#zoomFrame').hidden = !this.on;
    $('#btnZoomBox').classList.toggle('on', this.on);
    if (this.on) { this.position(); this.layout(); this.placeFrame(); this.refresh(); this.scrollIntoView(); }
  },
  position() {
    const bottom = (!shield.hidden ? shield.offsetHeight : 0) + 12;
    $('#zoomBox').style.bottom = `calc(${shield.hidden ? 76 : bottom}px + var(--safe-b))`;
  },
  layout() {
    if (!this.on) return;
    const box = $('.zb-canvas');
    const cssW = box.clientWidth || (window.innerWidth - 90);
    const cssH = clamp(Math.round(window.innerHeight * .24), 150, 260);
    box.style.height = cssH + 'px';
    this.frame.w = this.frame.h * cssW / cssH; // mantém proporção da caixa
    this.k = cssW / this.frame.w;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    for (const c of [zS, zA]) { c.width = Math.round(cssW * dpr); c.height = Math.round(cssH * dpr); c.style.width = cssW + 'px'; c.style.height = cssH + 'px'; }
    const m = [this.k * dpr, 0, 0, this.k * dpr, -this.frame.x * this.k * dpr, -this.frame.y * this.k * dpr];
    zactx.setTransform(...m); this.m = m;
  },
  placeFrame() {
    if (!this.on || !S.page) return;
    const f = this.frame, el = $('#zoomFrame');
    el.style.left = f.x * S.k + 'px'; el.style.top = f.y * S.k + 'px';
    el.style.width = f.w * S.k + 'px'; el.style.height = f.h * S.k + 'px';
  },
  refresh() {
    if (!this.on || !S.page) return;
    const f = this.frame;
    zsctx.setTransform(1, 0, 0, 1, 0, 0);
    zsctx.fillStyle = S.doc.type === 'pdf' ? '#fff' : PAPER[S.theme]; zsctx.fillRect(0, 0, zS.width, zS.height);
    if (S.bg) {
      const sx = S.bg.width / S.page.w;
      zsctx.drawImage(S.bg, f.x * sx, f.y * sx, f.w * sx, f.h * sx, 0, 0, zS.width, zS.height);
    }
    zsctx.setTransform(...this.m);
    const th = strokeTheme();
    for (const s of S.page.strokes) {
      const b = s.bb; if (b.x1 < f.x || b.x0 > f.x + f.w || b.y1 < f.y || b.y0 > f.y + f.h) continue;
      drawStroke(zsctx, s, th);
    }
  },
  move(dx, dy) {
    const f = this.frame;
    f.x += dx; f.y += dy;
    if (f.x + f.w > S.page.w + 4) { f.x = MARGIN_LEFT - 8; f.y += LINE; }   // quebra de linha
    if (f.x < 0) f.x = 0;
    f.y = clamp(f.y, 0, S.page.h - f.h);
    this.layout(); this.placeFrame(); this.refresh(); this.scrollIntoView();
  },
  advance(dir = 1) { this.move(dir * this.frame.w * .72, 0); },
  newline() { this.frame.x = MARGIN_LEFT - 8; this.move(0, LINE); },
  maybeAdvance(s) {
    if (S.settings.autoAdvance && s.bb.x1 > this.frame.x + this.frame.w * .82) this.advance(1);
  },
  scrollIntoView() {
    const top = this.frame.y * S.k + wrap.offsetTop - 140;
    if (top < stage.scrollTop || top > stage.scrollTop + stage.clientHeight * .45) stage.scrollTo({ top, behavior: 'smooth' });
  }
};
bindSurface(zA, ZB.surf);

/* arrastar a moldura na página */
(() => {
  const el = $('#zoomFrame'); let d = null;
  el.addEventListener('pointerdown', e => { e.stopPropagation(); d = { id: e.pointerId, x: e.clientX, y: e.clientY, fx: ZB.frame.x, fy: ZB.frame.y }; el.setPointerCapture(e.pointerId); });
  el.addEventListener('pointermove', e => {
    if (!d || d.id !== e.pointerId) return;
    ZB.frame.x = clamp(d.fx + (e.clientX - d.x) / S.k, 0, S.page.w - ZB.frame.w);
    ZB.frame.y = clamp(d.fy + (e.clientY - d.y) / S.k, 0, S.page.h - ZB.frame.h);
    ZB.placeFrame();
  });
  el.addEventListener('pointerup', () => {
    if (!d) return; d = null;
    if (S.doc.paper === 'lined') { // encaixa na pauta
      const n = Math.round((ZB.frame.y + ZB.frame.h * .74 - MARGIN_TOP) / LINE);
      ZB.frame.y = MARGIN_TOP + n * LINE - ZB.frame.h * .74;
    }
    ZB.layout(); ZB.placeFrame(); ZB.refresh();
  });
})();

/* =====================================================================
   8. HISTÓRICO (desfazer/refazer por página) + salvamento
   ===================================================================== */
function hist() {
  const k = S.doc.id + ':' + S.pageIndex;
  if (!S.hist.has(k)) S.hist.set(k, { u: [], r: [] });
  return S.hist.get(k);
}
function pushHist(a) { const h = hist(); h.u.push(a); if (h.u.length > 200) h.u.shift(); h.r.length = 0; updateUndoBtns(); }
function updateUndoBtns() { if (!S.doc) return; const h = hist(); $('#btnUndo').disabled = !h.u.length; $('#btnRedo').disabled = !h.r.length; $('#btnUndo').style.opacity = h.u.length ? 1 : .35; $('#btnRedo').style.opacity = h.r.length ? 1 : .35; }
function undo() {
  const h = hist(), a = h.u.pop(); if (!a) return; const st = S.page.strokes;
  if (a.t === 'add') { const i = st.lastIndexOf(a.s); if (i > -1) st.splice(i, 1); }
  else if (a.t === 'erase') for (let j = a.items.length - 1; j >= 0; j--) st.splice(a.items[j].i, 0, a.items[j].s);
  else if (a.t === 'replace') S.page.strokes = a.before.slice();
  h.r.push(a); renderStatic(); save(); updateUndoBtns();
}
function redo() {
  const h = hist(), a = h.r.pop(); if (!a) return; const st = S.page.strokes;
  if (a.t === 'add') st.push(a.s);
  else if (a.t === 'erase') for (const it of a.items) { const i = st.indexOf(it.s); if (i > -1) st.splice(i, 1); }
  else if (a.t === 'replace') S.page.strokes = a.after.slice();
  h.u.push(a); renderStatic(); save(); updateUndoBtns();
}

let saveTimer = null;
function save() { S.dirty = true; clearTimeout(saveTimer); saveTimer = setTimeout(flushSave, 500); }
async function flushSave() {
  clearTimeout(saveTimer);
  if (!S.dirty || !S.page) return;
  S.dirty = false;
  const page = { ...S.page, strokes: S.page.strokes.map(({ bb, ...s }) => s) };
  await DB.put('pages', page);
  S.doc.updatedAt = Date.now();
  await DB.put('docs', S.doc);
  Sync.schedule();
}

/* =====================================================================
   9. ARRUMAR LETRA — alinhamento, inclinação, tamanho, espaçamento
   ===================================================================== */
const Tidy = {
  run(scope) {
    const pens = S.page.strokes.filter(s => s.tool === 'pen' && s.pts.length > 1);
    if (!pens.length) return toast('Nada escrito para arrumar');
    const H = Math.max(8, pct(pens.map(s => s.bb.y1 - s.bb.y0), .6)); // altura típica de letra
    let lines = this.groupLines(pens, H);
    if (scope === 'line') {
      const last = [...pens].reverse().find(s => s.bb.y1 - s.bb.y0 > H * .35) || pens[pens.length - 1];
      lines = lines.filter(l => l.includes(last));
    }
    const map = new Map();
    for (const l of lines) this.fixLine(l, H, map);
    const before = S.page.strokes.slice();
    const after = before.map(s => map.get(s) || s);
    S.page.strokes = after.slice();
    pushHist({ t: 'replace', before, after });
    renderStatic(); save();
    toast(scope === 'line' ? 'Linha arrumada ✨' : 'Página arrumada ✨');
  },

  /* Segue cada linha da esquerda para a direita — funciona mesmo se a linha
     estiver torta ou atravessar a pauta. Pingos e acentos vão para a letra mais próxima. */
  groupLines(strokes, H) {
    const big = [], tiny = [];
    for (const s of strokes) ((s.bb.y1 - s.bb.y0 < H * .35 && s.bb.x1 - s.bb.x0 < H * .6) ? tiny : big).push(s);
    big.sort((a, b) => a.bb.x0 - b.bb.x0);
    const lines = [];
    for (const s of big) {
      const cy = (s.bb.y0 + s.bb.y1) / 2, h = s.bb.y1 - s.bb.y0;
      let best = null, bd = 1e9;
      for (const l of lines) {
        if (s.bb.x0 - l.x1 > H * 8) continue;
        const d = Math.abs(cy - l.cy);
        if (d < Math.max(H, Math.min(h, H * 2)) * .7 && d < bd) { bd = d; best = l; }
      }
      if (!best) { best = { s: [], x1: -1e9, cy }; lines.push(best); }
      best.s.push(s); best.x1 = Math.max(best.x1, s.bb.x1);
      best.cy = best.cy * .5 + cy * .5; // acompanha a inclinação
    }
    // base de cada linha perto de um x (mediana dos fundos das letras vizinhas)
    const baseAt = (l, x) => {
      const near = l.s.filter(s => Math.abs((s.bb.x0 + s.bb.x1) / 2 - x) < H * 4);
      return median((near.length ? near : l.s).map(s => s.bb.y1));
    };
    const dist = (y, a, b) => y < a ? a - y : y > b ? y - b : 0;
    for (const t of tiny) {
      const cy = (t.bb.y0 + t.bb.y1) / 2, cx = (t.bb.x0 + t.bb.x1) / 2; let best = null, bd = 1e9;
      for (const l of lines) {
        const b = baseAt(l, cx);
        // ponto/vírgula fica na base; pingo/acento fica acima das letras
        const d = Math.min(dist(cy, b - H * .3, b + H * .6), dist(cy, b - H * 1.9, b - H * .5) + .1);
        if (d < bd) { bd = d; best = l; }
      }
      if (!best) { best = { s: [], x1: t.bb.x1, cy }; lines.push(best); }
      best.s.push(t);
    }
    return lines.map(l => l.s);
  },

  fixLine(strokes, H, map) {
    const cp = strokes.map(s => ({ ...s, pts: s.pts.map(p => p.slice()) }));
    strokes.forEach((s, i) => map.set(s, cp[i]));
    const bbOf = list => { let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; for (const s of list) for (const p of s.pts) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; } return { x0, x1, y0, y1 }; };
    const each = (list, fn) => { for (const s of list) for (const p of s.pts) fn(p); };

    // 1) LETRAS: traços sobrepostos na horizontal formam uma letra (nunca é quebrada)
    const items = cp.map(s => ({ s, b: bbOf([s]) })).sort((a, b) => a.b.x0 - b.b.x0);
    const glyphs = [];
    for (const o of items) {
      const g = glyphs[glyphs.length - 1];
      if (g && o.b.x0 < g.x1 + H * .08) { g.s.push(o.s); g.x1 = Math.max(g.x1, o.b.x1); }
      else glyphs.push({ s: [o.s], x1: o.b.x1 });
    }
    const baseOf = g => { // fundo do "corpo" da letra: ignora pingos e a perna do g/p/q
      const gb = bbOf(g.s), mid = gb.y0 + (gb.y1 - gb.y0) * .45;
      if (g.s.length === 1 && gb.x1 - gb.x0 > H * 1.2) { // palavra cursiva de um traço só
        const ys = g.s[0].pts.map(p => p[1]); return pct(ys, .85);
      }
      const bottoms = g.s.map(s => bbOf([s])).filter(b => b.y1 - b.y0 > H * .3 && b.y1 > mid).map(b => b.y1);
      return bottoms.length ? Math.min(...bottoms) : gb.y1;
    };
    const hasBody = g => g.s.some(s => { const b = bbOf([s]); return b.y1 - b.y0 > H * .3; });

    // 2) INCLINAÇÃO: regressão das bases, descartando descendentes (g, p, q, j…)
    if (glyphs.length >= 3) {
      let P = glyphs.map(g => { const b = bbOf(g.s); return [(b.x0 + b.x1) / 2, baseOf(g)]; });
      const fit = Q => {
        const mx = Q.reduce((a, p) => a + p[0], 0) / Q.length, my = Q.reduce((a, p) => a + p[1], 0) / Q.length;
        let n = 0, d = 0; for (const p of Q) { n += (p[0] - mx) * (p[1] - my); d += (p[0] - mx) ** 2; }
        return { mx, my, m: d ? n / d : 0 };
      };
      let f = fit(P);
      const inl = P.filter(p => Math.abs(p[1] - (f.my + f.m * (p[0] - f.mx))) < H * .35);
      if (inl.length >= 2) f = fit(inl);
      const ang = clamp(Math.atan(f.m), -.3, .3);
      if (Math.abs(ang) > .003) {
        const c = Math.cos(-ang), sn = Math.sin(-ang);
        each(cp, p => { const dx = p[0] - f.mx, dy = p[1] - f.my; p[0] = f.mx + dx * c - dy * sn; p[1] = f.my + dx * sn + dy * c; });
      }
    }

    // 3) BASE COMUM: primeiro por palavra, depois ajuste fino por letra
    const bases = glyphs.map(baseOf);
    let target = median(bases);
    if (S.doc.paper === 'lined') { // encaixa na linha da pauta mais próxima
      const ry = MARGIN_TOP + Math.round((target - MARGIN_TOP) / LINE) * LINE;
      if (Math.abs(ry - target) < LINE * .6) target = ry - 3;
    }
    const words = [];
    glyphs.forEach((g, i) => {
      const b = bbOf(g.s), w = words[words.length - 1];
      if (w && b.x0 - w.x1 < H * .45) { w.g.push(i); w.x1 = Math.max(w.x1, b.x1); }
      else words.push({ g: [i], x1: b.x1 });
    });
    for (const w of words) {
      const dy = clamp(target - median(w.g.map(i => bases[i])), -H * 1.5, H * 1.5);
      for (const i of w.g) { each(glyphs[i].s, p => { p[1] += dy; }); bases[i] += dy; }
    }
    glyphs.forEach((g, i) => { // cada letra na base (a perna do g/p já foi ignorada; apóstrofos ficam)
      if (!hasBody(g)) return;
      const dy = clamp(target - bases[i], -H, H);
      each(g.s, p => { p[1] += dy; });
    });

    // 4) TAMANHO: aproxima a altura das palavras da altura média
    const wh = words.map(w => target - median(w.g.map(i => bbOf(glyphs[i].s).y0)));
    const mh = median(wh);
    words.forEach((w, k) => {
      if (wh[k] < mh * .4) return;
      const f = clamp(mh / wh[k], .85, 1.18); if (Math.abs(f - 1) < .04) return;
      const x0 = bbOf(w.g.flatMap(i => glyphs[i].s)).x0;
      for (const i of w.g) each(glyphs[i].s, p => { p[0] = x0 + (p[0] - x0) * f; p[1] = target + (p[1] - target) * f; });
    });

    // 5) ESPAÇAMENTO: regular entre letras e uniforme entre palavras
    const gb = glyphs.map(g => bbOf(g.s));
    const inGaps = [], wGaps = [];
    words.forEach((w, k) => {
      for (let j = 1; j < w.g.length; j++) inGaps.push(gb[w.g[j]].x0 - gb[w.g[j - 1]].x1);
      if (k) wGaps.push(gb[w.g[0]].x0 - gb[words[k - 1].g[words[k - 1].g.length - 1]].x1);
    });
    const gIn = clamp(median(inGaps), -H * .1, H * .25), gW = clamp(median(wGaps), H * .6, H * 1.1);
    let cursor = null, prev = null;
    words.forEach((w, k) => w.g.forEach((i, j) => {
      const b = gb[i];
      if (cursor !== null) {
        const want = cursor + (j === 0 ? gW : (b.x0 - gb[prev].x1) * .5 + gIn * .5);
        const dx = want - b.x0;
        each(glyphs[i].s, p => { p[0] += dx; });
        cursor = b.x1 + dx;
      } else cursor = b.x1;
      prev = i;
    }));

    // 6) TRAÇO LIMPO: tira tremores e uniformiza a espessura
    for (const s of cp) {
      s.pts = this.smooth(s.pts, s.size);
      s.pts.forEach(p => { p[0] = r1(p[0]); p[1] = r1(p[1]); p[2] = r2(p[2]); });
      s.bb = bbox(s);
    }
  },

  smooth(pts, size) {
    if (pts.length < 5) return pts.map(p => [p[0], p[1], p[2] * .4 + size * .6]);
    let a = pts;
    for (let pass = 0; pass < 2; pass++) {
      const b = [a[0]];
      for (let i = 1; i < a.length - 1; i++) b.push([
        a[i - 1][0] * .25 + a[i][0] * .5 + a[i + 1][0] * .25,
        a[i - 1][1] * .25 + a[i][1] * .5 + a[i + 1][1] * .25,
        a[i][2] * .4 + size * .6
      ]);
      b.push(a[a.length - 1]); a = b;
    }
    return a;
  }
};

/* =====================================================================
   10. ESTANTE
   ===================================================================== */
async function renderShelf() {
  S.docs = (await DB.all('docs')).sort((a, b) => b.updatedAt - a.updatedAt);
  const list = S.docs.filter(d => S.filter === 'all' || d.type === S.filter);
  const fmt = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short' });
  $('#grid').innerHTML = `
    <article class="card add" data-act="new"><div class="cover"><svg class="i"><use href="#i-book"/></svg>Novo caderno</div></article>
    <article class="card add" data-act="import"><div class="cover"><svg class="i"><use href="#i-doc"/></svg>Importar PDF</div></article>
    ${list.map(d => `
    <article class="card" data-id="${d.id}">
      ${d.type === 'pdf'
        ? `<div class="cover pdf">${d.thumb ? `<img src="${d.thumb}" alt="">` : ''}<span class="badge">PDF</span></div>`
        : `<div class="cover nb" style="--c:${d.cover}"><div class="label">${esc(d.title)}</div></div>`}
      <div class="meta"><div><b>${esc(d.title)}</b><small>${fmt.format(d.updatedAt)} · ${d.pageCount} pág.${d.syncedAt >= d.updatedAt ? ' · ☁︎' : ''}</small></div>
      <button class="more" data-more="${d.id}"><svg class="i"><use href="#i-more"/></svg></button></div>
    </article>`).join('')}`;
}

$('#grid').addEventListener('click', async e => {
  const more = e.target.closest('[data-more]');
  if (more) return docMenu(S.docs.find(d => d.id === more.dataset.more));
  const card = e.target.closest('.card'); if (!card) return;
  if (card.dataset.act === 'new') return newNotebook();
  if (card.dataset.act === 'import') return $('#pdfInput').click();
  openDoc(card.dataset.id);
});
$('#shelfTabs').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  $$('#shelfTabs button').forEach(x => x.classList.toggle('on', x === b));
  S.filter = b.dataset.f; renderShelf();
});

function sheet(title, actions) {
  return new Promise(res => {
    const d = $('#dlgSheet'); $('#sheetTitle').textContent = title;
    $('#sheetBody').innerHTML = actions.map((a, i) => `<button value="${i}" class="${a.danger ? 'danger' : ''}">${a.label}</button>`).join('');
    d.onclose = () => { const v = d.returnValue; res(v === '' ? null : actions[+v]?.id); };
    d.returnValue = ''; d.showModal();
  });
}
function ask(title, value = '') {
  return new Promise(res => {
    const d = $('#dlgAsk'); $('#askTitle').textContent = title; $('#askInput').value = value;
    d.onclose = () => res(d.returnValue === 'ok' ? $('#askInput').value.trim() : null);
    d.returnValue = 'cancel'; d.showModal(); setTimeout(() => $('#askInput').select(), 50);
  });
}

async function docMenu(doc) {
  const a = await sheet(doc.title, [
    { id: 'rename', label: 'Renomear' },
    { id: 'export', label: 'Exportar PDF' },
    { id: 'drive', label: 'Salvar PDF anotado no Drive' },
    { id: 'delete', label: 'Excluir', danger: true }
  ]);
  if (a === 'rename') {
    const t = await ask('Renomear', doc.title); if (!t) return;
    doc.title = t; doc.updatedAt = Date.now(); await DB.put('docs', doc); renderShelf(); Sync.schedule();
  } else if (a === 'export') exportDoc(doc, 'download');
  else if (a === 'drive') exportDoc(doc, 'drive');
  else if (a === 'delete') {
    if (!confirm(`Excluir "${doc.title}"? Ele também irá para a lixeira do Google Drive.`)) return;
    await DB.deleteDoc(doc.id);
    if (doc.driveJsonId || doc.driveSrcId) await Sync.queueDelete([doc.driveJsonId, doc.driveSrcId].filter(Boolean));
    renderShelf(); toast('Excluído');
  }
}

/* Novo caderno */
let newCover = COVERS[2], newPaper = 'lined';
$('#coverSwatches').innerHTML = COVERS.map(c => `<button type="button" style="--sw:${c}" data-c="${c}"></button>`).join('');
$('#coverSwatches').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; newCover = b.dataset.c; $$('#coverSwatches button').forEach(x => x.classList.toggle('on', x === b)); });
$('#paperSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; newPaper = b.dataset.p; $$('#paperSeg button').forEach(x => x.classList.toggle('on', x === b)); });
function newNotebook() {
  const d = $('#dlgNew'); $('#newTitle').value = '';
  $$('#coverSwatches button').forEach(x => x.classList.toggle('on', x.dataset.c === newCover));
  d.returnValue = 'cancel';
  d.onclose = async () => {
    if (d.returnValue !== 'ok') return;
    const now = Date.now();
    const doc = { id: uid(), type: 'notebook', title: $('#newTitle').value.trim() || 'Caderno', cover: newCover, paper: newPaper, pageCount: 1, createdAt: now, updatedAt: now, syncedAt: 0, lastPage: 0 };
    await DB.put('docs', doc); openDoc(doc.id);
  };
  d.showModal();
}

/* =====================================================================
   11. IMPORTAÇÃO DE PDF (pdf.js, página por página)
   ===================================================================== */
async function setupPdfJs() {
  if (!window.pdfjsLib || setupPdfJs.done) return;
  setupPdfJs.done = true;
  try { // worker via blob same-origin (funciona offline com o cache do Service Worker)
    const txt = await (await fetch(PDFJS_WORKER)).text();
    pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([txt], { type: 'text/javascript' }));
  } catch { pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER; }
}

$('#pdfInput').addEventListener('change', async e => {
  const files = [...e.target.files]; e.target.value = '';
  for (const f of files) await importPdf(f);
  renderShelf();
});

async function importPdf(file) {
  if (!window.pdfjsLib) return toast('pdf.js não carregou — abra o app online uma vez.');
  await setupPdfJs();
  toast(`Importando ${file.name}…`, 60000);
  try {
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const sizes = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const vp = (await pdf.getPage(i)).getViewport({ scale: 1 });
      sizes.push(Math.round(PAGE_W * vp.height / vp.width));
    }
    // miniatura da capa
    const p1 = await pdf.getPage(1), v = p1.getViewport({ scale: 1 });
    const tv = p1.getViewport({ scale: 320 / v.width });
    const c = document.createElement('canvas'); c.width = tv.width; c.height = tv.height;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    await p1.render({ canvasContext: x, viewport: tv }).promise;
    const now = Date.now();
    const doc = { id: uid(), type: 'pdf', title: file.name.replace(/\.pdf$/i, ''), pageCount: pdf.numPages, sizes, thumb: c.toDataURL('image/jpeg', .72), createdAt: now, updatedAt: now, syncedAt: 0, lastPage: 0 };
    await DB.put('files', { docId: doc.id, blob: new Blob([await file.arrayBuffer()], { type: 'application/pdf' }) });
    await DB.put('docs', doc);
    pdf.destroy();
    toast(`${doc.title}: ${doc.pageCount} páginas importadas`);
    Sync.schedule();
  } catch (err) { console.error(err); toast('Falha ao importar: ' + err.message); }
}

/* =====================================================================
   12. EXPORTAÇÃO (pdf-lib)
   ===================================================================== */
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Sem conexão para carregar ' + src)); document.head.appendChild(s); });
}

async function buildPdf(doc) {
  if (!window.PDFLib) await loadScript(PDFLIB_URL);
  const { PDFDocument } = PDFLib;
  await flushSave();
  const pages = new Map((await DB.pagesOf(doc.id)).map(p => [p.index, p]));
  const raster = (w, h, page, paper) => { // traços (e papel) em PNG/JPEG de alta resolução
    const scale = 2.2, c = document.createElement('canvas');
    c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    const x = c.getContext('2d'); const k = c.width / page.w;
    x.setTransform(k, 0, 0, k, 0, 0);
    if (paper) drawPaper(x, page.w, page.h, paper, 'light');
    for (const s of page.strokes) drawStroke(x, s, 'light');
    return new Promise(r => c.toBlob(b => b.arrayBuffer().then(r), paper ? 'image/jpeg' : 'image/png', .92));
  };
  let out;
  if (doc.type === 'pdf') {
    const f = await DB.get('files', doc.id);
    out = await PDFDocument.load(await f.blob.arrayBuffer(), { ignoreEncryption: true });
    const pp = out.getPages();
    for (let i = 0; i < pp.length; i++) {
      const page = pages.get(i); if (!page || !page.strokes.length) continue;
      const { width, height } = pp[i].getSize();
      const rot = pp[i].getRotation().angle % 360;
      const [vw, vh] = (rot === 90 || rot === 270) ? [height, width] : [width, height];
      const img = await out.embedPng(await raster(vw, vh, page));
      if (rot === 0) pp[i].drawImage(img, { x: 0, y: 0, width: vw, height: vh });
      else if (rot === 90) pp[i].drawImage(img, { x: width, y: 0, width: vw, height: vh, rotate: PDFLib.degrees(90) });
      else if (rot === 180) pp[i].drawImage(img, { x: width, y: height, width: vw, height: vh, rotate: PDFLib.degrees(180) });
      else pp[i].drawImage(img, { x: 0, y: height, width: vw, height: vh, rotate: PDFLib.degrees(270) });
    }
  } else {
    out = await PDFDocument.create();
    for (let i = 0; i < doc.pageCount; i++) {
      const page = pages.get(i) || { w: PAGE_W, h: A4_H, strokes: [] };
      const w = 595.28, h = w * page.h / page.w;
      const img = await out.embedJpg(await raster(w, h, page, doc.paper));
      out.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
    }
  }
  out.setTitle(doc.title); out.setProducer('Caderno Digital');
  return new Blob([await out.save()], { type: 'application/pdf' });
}

async function exportDoc(doc, mode) {
  try {
    toast('Gerando PDF…', 60000);
    const blob = await buildPdf(doc), name = doc.title + '.pdf';
    if (mode === 'drive') {
      await Sync.ensureToken(true);
      doc.driveExportId = await Drive.upload({ name: doc.title + ' (anotado).pdf', mime: 'application/pdf', blob, id: doc.driveExportId, props: { cadernoId: doc.id, role: 'export' } });
      await DB.put('docs', doc); toast('PDF salvo no Drive ☁︎');
    } else if (mode === 'share' && navigator.canShare?.({ files: [new File([blob], name, { type: 'application/pdf' })] })) {
      await navigator.share({ files: [new File([blob], name, { type: 'application/pdf' })], title: doc.title });
      toast('Pronto');
    } else {
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000); toast('PDF exportado');
    }
  } catch (e) { console.error(e); toast('Erro ao exportar: ' + (e.message || e.error || e)); }
}

/* =====================================================================
   13. GOOGLE DRIVE v3 (Google Identity Services, escopo drive.file)
   ===================================================================== */
const Drive = {
  token: null, exp: 0, client: null,
  get configured() { return !CLIENT_ID.startsWith('COLE_AQUI'); },
  get linked() { return localStorage.getItem('cd-linked') === '1'; },
  get ready() { return !!this.token && Date.now() < this.exp - 60000; },
  init() {
    try { const t = JSON.parse(localStorage.getItem('cd-token') || 'null'); if (t) { this.token = t.t; this.exp = t.e; } } catch { }
    if (!this.configured) return;
    const boot = (n = 0) => {
      if (window.google?.accounts?.oauth2) {
        this.client = google.accounts.oauth2.initTokenClient({ client_id: CLIENT_ID, scope: DRIVE_SCOPE, callback: () => { } });
      } else if (n < 40) setTimeout(() => boot(n + 1), 500);
    };
    boot();
  },
  login(silent = false) {
    return new Promise((res, rej) => {
      if (!this.configured) return rej(new Error('Configure o CLIENT_ID em app.js (veja o README).'));
      if (!this.client) return rej(new Error('Login do Google indisponível (offline?)'));
      this.client.callback = r => {
        if (r.error) return rej(new Error(r.error));
        this.token = r.access_token; this.exp = Date.now() + r.expires_in * 1000;
        localStorage.setItem('cd-token', JSON.stringify({ t: this.token, e: this.exp }));
        localStorage.setItem('cd-linked', '1'); res();
      };
      this.client.error_callback = e => rej(new Error(e.message || e.type || 'login cancelado'));
      this.client.requestAccessToken({ prompt: silent || this.linked ? '' : 'consent' });
    });
  },
  logout() {
    if (this.token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(this.token, () => { });
    this.token = null; this.exp = 0;
    ['cd-token', 'cd-linked', 'cd-folder'].forEach(k => localStorage.removeItem(k));
  },
  async req(url, opt = {}) {
    if (!url.startsWith('http')) url = 'https://www.googleapis.com/drive/v3/' + url;
    const r = await fetch(url, { ...opt, headers: { ...(opt.headers || {}), Authorization: 'Bearer ' + this.token } });
    if (r.status === 401) { this.token = null; this.exp = 0; throw new Error('auth'); }
    if (!r.ok) { const e = new Error(`Drive ${r.status}: ${await r.text()}`); e.status = r.status; throw e; }
    return r;
  },
  async folder() {
    const cached = localStorage.getItem('cd-folder');
    if (cached) {
      try { const f = await (await this.req(`files/${cached}?fields=id,trashed`)).json(); if (!f.trashed) return cached; } catch (e) { if (e.message === 'auth') throw e; }
    }
    const q = encodeURIComponent(`name='${DRIVE_FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
    const j = await (await this.req(`files?q=${q}&fields=files(id)&spaces=drive`)).json();
    let id = j.files[0]?.id;
    if (!id) {
      id = (await (await this.req('files?fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: DRIVE_FOLDER, mimeType: 'application/vnd.google-apps.folder' }) })).json()).id;
    }
    localStorage.setItem('cd-folder', id); return id;
  },
  async upload({ name, mime, blob, id, props }) {
    const meta = { name, mimeType: mime, appProperties: props };
    if (!id) meta.parents = [await this.folder()];
    const fd = new FormData();
    fd.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
    fd.append('file', blob);
    const url = 'https://www.googleapis.com/upload/drive/v3/files' + (id ? '/' + id : '') + '?uploadType=multipart&fields=id';
    try {
      return (await (await this.req(url, { method: id ? 'PATCH' : 'POST', body: fd })).json()).id;
    } catch (e) {
      if (id && e.status === 404) return this.upload({ name, mime, blob, props }); // apagado no Drive → recria
      throw e;
    }
  },
  async trash(id) {
    try { await this.req(`files/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) }); }
    catch (e) { if (e.status !== 404) throw e; }
  },
  async listBundles() {
    const folder = await this.folder();
    const q = encodeURIComponent(`'${folder}' in parents and trashed=false and appProperties has { key='role' and value='data' }`);
    return (await (await this.req(`files?q=${q}&fields=files(id,name,modifiedTime)&pageSize=1000`)).json()).files;
  }
};

const Sync = {
  busy: false, again: false, state: 'off',
  setState(st, txt) {
    this.state = st;
    const chip = $('#syncChip'), btn = $('#btnDrive');
    btn.classList.toggle('linked', Drive.linked);
    btn.querySelector('span').textContent = Drive.linked ? 'Google Drive' : 'Entrar com Google';
    chip.hidden = !Drive.linked;
    chip.className = 'chip' + (st === 'ok' ? ' ok' : st === 'pending' || st === 'error' ? ' warn' : '');
    chip.textContent = txt || { ok: '✓ Sincronizado', syncing: '⟳ Sincronizando…', pending: '⟳ Toque para sincronizar', offline: '◌ Offline — salvo no aparelho', error: '⚠ Erro — toque para tentar' }[st] || '';
  },
  schedule: debounce(() => Sync.run(), 4000),
  async ensureToken(interactive) {
    if (Drive.ready) return;
    if (!interactive) throw new Error('auth');
    await Drive.login(true);
  },
  async queueDelete(ids) {
    const q = (await DB.get('kv', 'pendingDeletes')) || [];
    await DB.put('kv', [...q, ...ids], 'pendingDeletes'); this.schedule();
  },
  async run(interactive = false) {
    if (!Drive.linked || (!S.settings.autoSync && !interactive)) return;
    if (!navigator.onLine) return this.setState('offline');
    if (this.busy) { this.again = true; return; }
    try { await this.ensureToken(interactive); } catch { return this.setState('pending'); }
    this.busy = true; this.setState('syncing');
    try {
      const dels = (await DB.get('kv', 'pendingDeletes')) || [];
      for (const id of dels) await Drive.trash(id);
      await DB.put('kv', [], 'pendingDeletes');
      if (S.doc) await flushSave();
      const docs = await DB.all('docs');
      for (const d of docs) if (!d.driveJsonId || d.updatedAt > (d.syncedAt || 0)) await this.pushDoc(d);
      this.setState('ok');
    } catch (e) {
      console.error(e); this.setState(e.message === 'auth' ? 'pending' : 'error');
    } finally {
      this.busy = false;
      if (this.again) { this.again = false; this.schedule(); }
    }
    if ($('#shelf').classList.contains('active')) renderShelf();
  },
  async pushDoc(d) {
    if (d.type === 'pdf' && !d.driveSrcId) {
      const f = await DB.get('files', d.id);
      if (f) d.driveSrcId = await Drive.upload({ name: d.title + '.pdf', mime: 'application/pdf', blob: f.blob, props: { cadernoId: d.id, role: 'src' } });
    }
    const pages = (await DB.pagesOf(d.id)).map(({ docId, ...p }) => p);
    const { driveJsonId, syncedAt, ...meta } = d;
    const bundle = { app: 'caderno-digital', v: 1, doc: meta, pages };
    const stamp = d.updatedAt;
    d.driveJsonId = await Drive.upload({ name: d.title + '.caderno.json', mime: 'application/json', blob: new Blob([JSON.stringify(bundle)], { type: 'application/json' }), id: driveJsonId, props: { cadernoId: d.id, role: 'data' } });
    // relê o doc para não sobrescrever edições feitas durante o upload
    const fresh = (S.doc && S.doc.id === d.id) ? S.doc : (await DB.get('docs', d.id)) || d;
    fresh.driveJsonId = d.driveJsonId; fresh.driveSrcId = d.driveSrcId; fresh.syncedAt = stamp;
    await DB.put('docs', fresh);
  },
  async restore() {
    try {
      await this.ensureToken(true);
      toast('Buscando cadernos no Drive…', 60000);
      const files = await Drive.listBundles(); let n = 0;
      for (const f of files) {
        const b = await (await Drive.req(`files/${f.id}?alt=media`)).json();
        if (b.app !== 'caderno-digital') continue;
        const local = await DB.get('docs', b.doc.id);
        if (local && local.updatedAt >= b.doc.updatedAt) continue;
        if (b.doc.type === 'pdf' && !(await DB.get('files', b.doc.id)) && b.doc.driveSrcId) {
          const blob = await (await Drive.req(`files/${b.doc.driveSrcId}?alt=media`)).blob();
          await DB.put('files', { docId: b.doc.id, blob });
        }
        await DB.replacePages(b.doc.id, b.pages);
        await DB.put('docs', { ...b.doc, driveJsonId: f.id, syncedAt: b.doc.updatedAt });
        n++;
      }
      toast(n ? `${n} item(ns) restaurado(s) do Drive` : 'Tudo já está atualizado');
      renderShelf();
    } catch (e) { console.error(e); toast('Falha ao restaurar: ' + e.message); }
  }
};

/* =====================================================================
   14. UI DO EDITOR
   ===================================================================== */
async function openDoc(id) {
  S.doc = await DB.get('docs', id); if (!S.doc) return;
  S.zoom = 1; S.pdf = null; S.pdfDocId = null; S.bg = null;
  if (S.doc.type === 'pdf') await setupPdfJs();
  $('#docTitle').textContent = S.doc.title;
  $('#btnAddPage').hidden = S.doc.type === 'pdf';
  $('#shelf').classList.remove('active'); $('#editor').classList.add('active');
  setShield(localStorage.getItem('cd-shield') === '1');
  await openPage(S.doc.lastPage || 0);
  if (ZB.on) { ZB.layout(); ZB.placeFrame(); ZB.refresh(); }
}

async function closeDoc() {
  await flushSave();
  if (S.doc) await DB.put('docs', S.doc);
  ZB.toggle(false);
  S.doc = null; S.page = null; S.pdf?.destroy?.(); S.pdf = null; S.bgCache.clear();
  $('#editor').classList.remove('active'); $('#shelf').classList.add('active');
  renderShelf();
  // botão "voltar" é um gesto do usuário: bom momento para renovar o token e sincronizar
  if (Drive.linked && S.settings.autoSync && navigator.onLine) Sync.run(!Drive.ready);
}

function renderToolbar() {
  $$('#toolbar [data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === S.tool));
  stage.classList.toggle('hand', S.tool === 'hand');
  const pal = PALETTES[S.tool];
  $('#colors').style.display = pal ? '' : 'none';
  if (pal) $('#colors').innerHTML = pal.map(c => `<button class="color ${S.colors[S.tool] === c ? 'on' : ''}" data-color="${c}" style="--sw:${c === 'ink' ? inkColor('ink') : c}"></button>`).join('');
  const sz = SIZES[S.tool];
  $('#sizes').style.display = sz ? '' : 'none';
  if (sz) $('#sizes').innerHTML = sz.map((v, i) => `<button class="size ${S.sizes[S.tool] === v ? 'on' : ''}" data-size="${v}"><i style="width:${5 + i * 5}px;height:${5 + i * 5}px"></i></button>`).join('');
}
$('#toolbar').addEventListener('click', e => {
  const t = e.target.closest('[data-tool]'), c = e.target.closest('[data-color]'), z = e.target.closest('[data-size]');
  if (t) S.tool = t.dataset.tool;
  if (c) S.colors[S.tool] = c.dataset.color;
  if (z) S.sizes[S.tool] = +z.dataset.size;
  if (t || c || z) { renderToolbar(); localStorage.setItem('cd-tools', JSON.stringify({ colors: S.colors, sizes: S.sizes })); }
});
$('#btnUndo').onclick = undo;
$('#btnRedo').onclick = redo;
$('#btnBack').onclick = closeDoc;
$('#btnPrev').onclick = () => S.pageIndex > 0 && openPage(S.pageIndex - 1);
$('#btnNext').onclick = () => S.pageIndex < S.doc.pageCount - 1 && openPage(S.pageIndex + 1);
$('#btnAddPage').onclick = async () => { S.doc.pageCount++; await DB.put('docs', S.doc); openPage(S.doc.pageCount - 1); toast('Nova página'); };
$('#btnShield').onclick = () => setShield(shield.hidden);
$('#btnZoomBox').onclick = () => ZB.toggle();
$('#zbPrev').onclick = () => ZB.advance(-1);
$('#zbNext').onclick = () => ZB.advance(1);
$('#zbEnter').onclick = () => ZB.newline();
$('#zbClose').onclick = () => ZB.toggle(false);
$('#btnTidy').onclick = async () => {
  const a = await sheet('Arrumar Letra', [{ id: 'line', label: '✨ Última linha escrita' }, { id: 'page', label: 'Página inteira' }]);
  if (a) Tidy.run(a);
};
$('#btnExport').onclick = async () => {
  const a = await sheet('Exportar', [
    { id: 'download', label: 'Baixar PDF' },
    { id: 'share', label: 'Compartilhar…' },
    { id: 'drive', label: 'Salvar PDF anotado no Google Drive' }
  ]);
  if (a) exportDoc(S.doc, a);
};
const rezoom = debounce(async () => { layout(); await loadBg(); renderStatic(); }, 120);
$('#btnZoomIn').onclick = () => { S.zoom = clamp(S.zoom + .25, .5, 3); rezoom(); };
$('#btnZoomOut').onclick = () => { S.zoom = clamp(S.zoom - .25, .5, 3); rezoom(); };

/* Tema: claro → creme → escuro (papel grafite) */
function applyTheme() {
  document.documentElement.dataset.theme = S.theme;
  $('meta[name=theme-color]').content = { light: '#f2f2f7', cream: '#efe9dc', dark: '#121214' }[S.theme];
  localStorage.setItem('cd-theme', S.theme);
}
function cycleTheme() {
  S.theme = { light: 'cream', cream: 'dark', dark: 'light' }[S.theme];
  applyTheme(); toast({ light: 'Papel branco', cream: 'Papel creme', dark: 'Papel grafite' }[S.theme]);
  if (S.doc) { renderToolbar(); loadBg().then(renderStatic); }
}
$('#btnTheme').onclick = cycleTheme;
$('#btnThemeShelf').onclick = cycleTheme;

/* Atalhos de teclado */
document.addEventListener('keydown', e => {
  if (!S.doc || e.target.matches('input')) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if (e.key === 'ArrowRight' || e.key === 'PageDown') $('#btnNext').click();
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') $('#btnPrev').click();
});

window.addEventListener('resize', debounce(() => { if (S.doc) { layout(); ZB.layout(); ZB.placeFrame(); loadBg().then(renderStatic); } }, 150));

/* =====================================================================
   15. AJUSTES + LOGIN
   ===================================================================== */
$('#btnSettings').onclick = async () => {
  const st = S.settings;
  $('#palmRange').value = st.palmRadius; $('#palmVal').textContent = st.palmRadius;
  $('#smoothRange').value = st.smoothing; $('#smoothVal').textContent = st.smoothing;
  $('#fingerPan').checked = st.fingerPan; $('#autoAdvance').checked = st.autoAdvance; $('#autoSync').checked = st.autoSync;
  $('#btnLogout').hidden = !Drive.linked;
  if (navigator.storage?.estimate) {
    const { usage, quota } = await navigator.storage.estimate();
    const persisted = await navigator.storage.persisted?.();
    $('#storageInfo').textContent = `Armazenamento local: ${(usage / 1048576).toFixed(1)} MB de ${(quota / 1073741824).toFixed(1)} GB${persisted ? ' · protegido contra limpeza' : ''}`;
  }
  $('#dlgSettings').showModal();
};
$('#palmRange').oninput = e => { S.settings.palmRadius = +e.target.value; $('#palmVal').textContent = e.target.value; saveSettings(); };
$('#smoothRange').oninput = e => { S.settings.smoothing = +e.target.value; $('#smoothVal').textContent = e.target.value; saveSettings(); };
$('#fingerPan').onchange = e => { S.settings.fingerPan = e.target.checked; saveSettings(); };
$('#autoAdvance').onchange = e => { S.settings.autoAdvance = e.target.checked; saveSettings(); };
$('#autoSync').onchange = e => { S.settings.autoSync = e.target.checked; saveSettings(); };
$('#btnRestore').onclick = () => { $('#dlgSettings').close(); Sync.restore(); };
$('#btnLogout').onclick = () => { Drive.logout(); Sync.setState('off'); $('#dlgSettings').close(); toast('Desconectado do Google'); };

$('#btnDrive').onclick = async () => {
  try {
    if (!Drive.linked || !Drive.ready) { await Drive.login(); toast('Conectado ao Google Drive'); }
    Sync.run(true);
  } catch (e) { toast(e.message); }
};
$('#syncChip').onclick = () => Sync.run(true);

window.addEventListener('online', () => Sync.schedule());
window.addEventListener('offline', () => Drive.linked && Sync.setState('offline'));
document.addEventListener('visibilitychange', () => { if (document.hidden) { flushSave(); if (S.doc) DB.put('docs', S.doc); } });

/* =====================================================================
   16. INICIALIZAÇÃO
   ===================================================================== */
(async function init() {
  applyTheme();
  try { const t = JSON.parse(localStorage.getItem('cd-tools') || 'null'); if (t) { Object.assign(S.colors, t.colors); Object.assign(S.sizes, t.sizes); } } catch { }
  renderToolbar();
  await DB.open();
  navigator.storage?.persist?.();
  await renderShelf();
  setupPdfJs();
  Drive.init();
  Sync.setState(navigator.onLine ? (Drive.ready ? 'ok' : 'pending') : 'offline');
  if (Drive.ready) Sync.schedule();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(console.warn);
})();
