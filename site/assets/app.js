/* Metallurgy Terminology Atlas: static single-page app.
   Reads data/{meta,concepts,terms,edges,drift}.json (shapes in docs/SCHEMA.md) and renders hash routes:
   #space (3D atlas, the start view; assets/space.js, loaded on demand), #home, #findings, #concept-<key>, #graph, #drift,
   #languages, #about. Needs the global `d3` (v7) loaded before it. */
/* global d3 */

const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const ROUTES = ['space', 'home', 'findings', 'graph', 'drift', 'languages', 'about'];
const ORIGIN_LABEL = {
  native: 'native term', native_craft: 'old craft word', transliteration: 'transliteration (sound)',
  calque: 'calque (meaning)', acronym: 'acronym', trade_name: 'trade name', standard: 'standard term', loan: 'loanword',
};
const ORIGIN_EXPLAIN = {
  transliteration: 'The name borrows the sound of a foreign word or person, e.g. 马氏体 mǎ-shì from Martens.',
  calque: 'The name translates the meaning piece by piece, e.g. 珠光体 "pearl-lustre body" for pearlite.',
  native_craft: 'An older native word from the craft tradition, reused for the scientific concept, e.g. 淬火.',
  other: 'Other formations: acronyms, standard terms and names not yet classified.',
};
const UNDIRECTED = new Set(['same_as', 'related']);
const EDGE_LABEL = {
  renamed_to: 'renamed to', translation_of: 'translation of', same_as: 'same as', broader: 'broader than',
  related: 'related to', depends_on: 'depends on',
};

const S = {
  D: null,
  cleanups: [],
  themeListeners: new Set(),
  home: { domain: null, lang: null },
  concept: { mode: 'share', lang: null },
  graph: { hiddenTypes: new Set(), hiddenLangs: new Set() },
  drift: { term: null, query: null, period: null },
  about: { lang: null },
  lastRoute: null,
  seedLists: [], // from data/corpora.json "seed_lists": each seed list has its own corpora under <base>/<corpus id>/
  seedList: null,
  base: 'data',
  corpora: [], // the current seed list's corpora; each corpus has its own <base>/<id>/ folder
  corpus: null,
  seedSet: 'all', // findings filter: 'all' | 'seed' (expert list) | 'llm' (LLM-added, docs/EXPANSION.md)
};

/* ---------- small helpers ---------- */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeSnippet = (s) => esc(s).replace(/&lt;mark&gt;/g, '<mark>').replace(/&lt;\/mark&gt;/g, '</mark>');
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const tokText = (t) => String(t ?? '').replace(/_/g, ' ');
const fmtInt = (n) => (n == null ? '–' : d3.format(',')(n));
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k === 'html') e.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return e;
}

function onCleanup(fn) { S.cleanups.push(fn); }
function onResize(fn) {
  let t = null;
  let lastW = window.innerWidth;
  const handler = () => {
    if (window.innerWidth === lastW) return;
    lastW = window.innerWidth;
    clearTimeout(t);
    t = setTimeout(fn, 160);
  };
  window.addEventListener('resize', handler);
  onCleanup(() => { window.removeEventListener('resize', handler); clearTimeout(t); });
}
function onTheme(fn) { S.themeListeners.add(fn); onCleanup(() => S.themeListeners.delete(fn)); }

const langColor = (l) => (l === 'en' ? 'var(--lang-en)' : l === 'zh' ? 'var(--lang-zh)' : 'var(--lang-other)');
const periodColor = (i) => `var(--t${(i % 5) + 1})`;
function langName(l) { return (S.D.meta.languages && S.D.meta.languages[l]) || (l ? l.toUpperCase() : '?'); }
function langAttr(l) { return l && l !== 'en' ? l : null; }
function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

/* ---------- greedy label placement ----------
   items: [{x, y, r, w, h, pri, sides?}] in one coordinate system.
   Returns, per item (same order), {x, y, show}: top-left corner of the label box, or show=false when every
   candidate side collides (the name is still in the tooltip). */
function placeLabels(items, bounds, { hide = true } = {}) {
  const boxes = [];
  const circles = items.map((it) => [it.x - it.r - 1, it.y - it.r - 1, it.x + it.r + 1, it.y + it.r + 1]);
  const overlap = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const order = items.map((it, i) => i).sort((a, b) => (items[b].pri || 0) - (items[a].pri || 0));
  const out = new Array(items.length);
  for (const i of order) {
    const it = items[i];
    const g = 4;
    const cand = {
      right: [it.x + it.r + g, it.y - it.h / 2],
      left: [it.x - it.r - g - it.w, it.y - it.h / 2],
      above: [it.x - it.w / 2, it.y - it.r - g - it.h + 2],
      below: [it.x - it.w / 2, it.y + it.r + g - 2],
    };
    let best = null;
    for (const side of it.sides || ['right', 'left', 'above', 'below']) {
      const [x0, y0] = cand[side];
      const box = [x0, y0, x0 + it.w, y0 + it.h];
      let cost = 0;
      for (const b of boxes) cost += overlap(box, b);
      circles.forEach((c, j) => { if (j !== i) cost += overlap(box, c) * 2; });
      if (bounds) {
        const out1 = Math.max(0, bounds[0] - box[0]) + Math.max(0, box[2] - bounds[2]) + Math.max(0, bounds[1] - box[1]) + Math.max(0, box[3] - bounds[3]);
        cost += out1 * it.h * 3;
      }
      if (!best || cost < best.cost) best = { cost, box };
      if (cost === 0) break;
    }
    const show = !hide || it.keep || best.cost < 6;
    if (show) boxes.push(best.box);
    out[i] = { x: best.box[0], y: best.box[1], show };
  }
  return out;
}
function textWidth(node, text, size) {
  let w = 0;
  try { w = node.getComputedTextLength(); } catch (e) { w = 0; }
  if (!w) for (const ch of String(text)) w += /[　-鿿]/.test(ch) ? size : size * 0.56;
  return w;
}

/* ---------- tooltip ---------- */
const tip = {
  el: null,
  show(html, ev) {
    if (!this.el) this.el = document.getElementById('tooltip');
    this.el.innerHTML = html;
    this.el.hidden = false;
    this.move(ev);
  },
  move(ev) {
    if (!this.el || this.el.hidden || !ev) return;
    const pad = 14;
    const r = this.el.getBoundingClientRect();
    let x = ev.clientX + pad;
    let y = ev.clientY + pad;
    if (x + r.width > window.innerWidth - 8) x = ev.clientX - r.width - pad;
    if (y + r.height > window.innerHeight - 8) y = ev.clientY - r.height - pad;
    this.el.style.left = `${Math.max(8, x)}px`;
    this.el.style.top = `${Math.max(8, y)}px`;
  },
  hide() { if (this.el) this.el.hidden = true; },
};

/* ---------- data loading & indexing ---------- */
async function loadJSON(name) {
  return fetchJSON(S.corpus ? `${S.base}/${S.corpus}/${name}.json` : `data/${name}.json`);
}

async function fetchJSON(path) {
  try {
    const r = await fetch(path, { cache: 'no-cache' });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) {
    return null;
  }
}

function slugKey(id) {
  return String(id).replace(/^c\./, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'concept';
}

function buildIndex(raw) {
  const meta = raw.meta && typeof raw.meta === 'object' ? raw.meta : {};
  const concepts = Array.isArray(raw.concepts) ? raw.concepts.filter((c) => c && c.id) : [];
  const terms = Array.isArray(raw.terms) ? raw.terms.filter((t) => t && t.id) : [];
  const edges = Array.isArray(raw.edges) ? raw.edges.filter((e) => e && e.source && e.target) : [];
  const drift = raw.drift && raw.drift.terms && Object.keys(raw.drift.terms).length ? raw.drift : null;

  const termById = new Map(terms.map((t) => [t.id, t]));
  const conceptById = new Map(concepts.map((c) => [c.id, c]));
  const termsByConcept = new Map(concepts.map((c) => [c.id, []]));
  for (const t of terms) {
    if (!termsByConcept.has(t.concept_id)) termsByConcept.set(t.concept_id, []);
    termsByConcept.get(t.concept_id).push(t);
  }
  const termColor = new Map();
  for (const [, ts] of termsByConcept) {
    ts.sort((a, b) => (a.lang === 'en' ? 0 : 1) - (b.lang === 'en' ? 0 : 1)
      || (a.first_year ?? 9999) - (b.first_year ?? 9999)
      || (b.n_docs ?? 0) - (a.n_docs ?? 0));
    ts.forEach((t, i) => termColor.set(t.id, `var(--c${(i % 6) + 1})`));
  }
  const keyOf = new Map();
  const byKey = new Map();
  for (const c of concepts) {
    let k = slugKey(c.id);
    while (byKey.has(k)) k += '-x';
    keyOf.set(c.id, k);
    byKey.set(k, c);
  }
  const edgesByNode = new Map();
  for (const e of edges) {
    for (const n of [e.source, e.target]) {
      if (!edgesByNode.has(n)) edgesByNode.set(n, []);
      edgesByNode.get(n).push(e);
    }
  }
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const t of terms) {
    for (const y of Object.keys(t.counts || {})) {
      const v = +y;
      if (Number.isFinite(v)) { y0 = Math.min(y0, v); y1 = Math.max(y1, v); }
    }
  }
  if (!Number.isFinite(y0)) { y0 = 1950; y1 = new Date().getFullYear(); }
  const tokenToTerm = new Map();
  for (const t of terms) if (t.drift_token) tokenToTerm.set(t.drift_token, t);
  const periodById = new Map((meta.periods || []).map((p, i) => [p.id, { ...p, index: i }]));
  return { meta, concepts, terms, edges, drift, termById, conceptById, termsByConcept, termColor, keyOf, byKey, edgesByNode, yearExtent: [y0, y1], tokenToTerm, periodById };
}

function conceptHref(cid) { const k = S.D.keyOf.get(cid); return k ? `#concept-${k}` : '#home'; }
function nodeLabel(id) {
  const t = S.D.termById.get(id);
  if (t) return t.surface || id;
  const c = S.D.conceptById.get(id);
  if (c) return c.label || id;
  return id;
}
function nodeConcept(id) {
  const t = S.D.termById.get(id);
  if (t) return t.concept_id;
  if (S.D.conceptById.has(id)) return id;
  return null;
}
function enTermCounts(cid) {
  const out = {};
  for (const t of S.D.termsByConcept.get(cid) || []) {
    if (t.lang !== 'en') continue;
    for (const [y, n] of Object.entries(t.counts || {})) out[y] = (out[y] || 0) + (+n || 0);
  }
  return out;
}
function firstYearByLang(cid, lang) {
  let best = null;
  for (const t of S.D.termsByConcept.get(cid) || []) {
    if (t.lang === lang && isNum(t.first_year)) best = best == null ? t.first_year : Math.min(best, t.first_year);
  }
  return best;
}
function taxonomyName(code) {
  const tax = S.D.meta.taxonomy || {};
  if (!code) return '';
  return tax[code] || tax[String(code).split('.')[0]] || '';
}
function domainShort(letter) {
  const name = (S.D.meta.taxonomy || {})[letter] || '';
  return name.split(/,| and /)[0].trim();
}

/* ---------- search ---------- */
function buildSearchIndex() {
  const entries = [];
  for (const t of S.D.terms) {
    const c = S.D.conceptById.get(t.concept_id);
    const keys = [t.surface, ...(t.variants || []), ...(t.abbrevs || []), t.romanization, t.gloss_en].filter(Boolean);
    entries.push({
      kind: 'term', id: t.id, conceptId: t.concept_id, keys: keys.map(norm), raw: keys, abbrevs: t.abbrevs || [],
      label: t.surface, lang: t.lang,
      sub: [t.abbrevs && t.abbrevs.length ? t.abbrevs.join(', ') : null, t.romanization].filter(Boolean).join(' · '),
      meta: `${langName(t.lang)} · ${c ? c.label : ''}`,
    });
  }
  for (const c of S.D.concepts) {
    entries.push({ kind: 'concept', id: c.id, conceptId: c.id, keys: [norm(c.label), norm(slugKey(c.id))], raw: [c.label], abbrevs: [], label: c.label, lang: 'en', sub: c.taxonomy && c.taxonomy.primary ? c.taxonomy.primary : '', meta: 'Concept' });
  }
  return entries;
}
function searchEntries(index, q) {
  const nq = norm(q);
  if (!nq) return [];
  const scored = [];
  for (const e of index) {
    let s = 0;
    for (const k of e.keys) {
      if (!k) continue;
      if (k === nq) s = Math.max(s, 100);
      else if (k.startsWith(nq)) s = Math.max(s, 75 - Math.min(20, k.length - nq.length));
      else if (k.includes(nq)) s = Math.max(s, 45);
    }
    if (e.abbrevs.includes(q.trim())) s += 10;
    if (e.kind === 'concept') s -= 2;
    if (s > 0) scored.push({ e, s });
  }
  scored.sort((a, b) => b.s - a.s || a.e.label.length - b.e.label.length);
  return scored.slice(0, 8).map((x) => x.e);
}

function searchBox() {
  const index = buildSearchIndex();
  const wrap = h('div', { class: 'search' });
  const input = h('input', { id: 'atlas-search', type: 'search', placeholder: 'Search any name: SLM, 马氏体, abnormal grain growth…', autocomplete: 'off', 'aria-label': 'Search terms in any language', role: 'combobox', 'aria-expanded': 'false', 'aria-controls': 'search-results' });
  const icon = d3.create('svg').attr('width', 18).attr('height', 18).attr('viewBox', '0 0 24 24').attr('aria-hidden', 'true');
  icon.append('circle').attr('cx', 10.5).attr('cy', 10.5).attr('r', 6.5).attr('fill', 'none').attr('stroke', 'currentColor').attr('stroke-width', 2);
  icon.append('path').attr('d', 'M15.5 15.5 21 21').attr('stroke', 'currentColor').attr('stroke-width', 2).attr('stroke-linecap', 'round');
  const list = h('div', { class: 'search-results', id: 'search-results', role: 'listbox', hidden: true });
  let results = [];
  let active = -1;
  const go = (e) => { if (e) location.hash = conceptHref(e.conceptId).slice(1); };
  const paint = () => {
    list.innerHTML = '';
    if (!results.length) {
      list.hidden = !input.value.trim();
      if (input.value.trim()) list.append(h('div', { class: 'muted', style: 'padding:8px 10px;font-size:var(--fs-sm)' }, `No name matches "${input.value.trim()}".`));
      input.setAttribute('aria-expanded', String(!list.hidden));
      return;
    }
    results.forEach((e, i) => {
      const b = h('button', { type: 'button', role: 'option', 'aria-selected': String(i === active), onclick: () => go(e) },
        h('span', { class: 'dot', style: `background:${langColor(e.lang)}` }),
        h('span', null, h('span', { class: 'r-term', lang: langAttr(e.lang) }, e.label), e.sub ? h('span', { class: 'muted' }, ` · ${e.sub}`) : null),
        h('span', { class: 'r-meta' }, e.meta));
      list.append(b);
    });
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };
  input.addEventListener('input', () => { results = searchEntries(index, input.value); active = results.length ? 0 : -1; paint(); });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') { ev.preventDefault(); if (results.length) { active = (active + 1) % results.length; paint(); } }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); if (results.length) { active = (active - 1 + results.length) % results.length; paint(); } }
    else if (ev.key === 'Enter') { ev.preventDefault(); go(results[active] || results[0]); }
    else if (ev.key === 'Escape') { list.hidden = true; input.setAttribute('aria-expanded', 'false'); }
  });
  const outside = (ev) => { if (!wrap.contains(ev.target)) { list.hidden = true; input.setAttribute('aria-expanded', 'false'); } };
  document.addEventListener('click', outside);
  onCleanup(() => document.removeEventListener('click', outside));
  wrap.append(icon.node(), input, list);

  // suggestions taken from the data
  const hints = [];
  const abbrevTerm = S.D.terms.find((t) => t.lang === 'en' && t.abbrevs && t.abbrevs.length && (S.D.edgesByNode.get(t.id) || []).some((e) => e.type === 'renamed_to'));
  if (abbrevTerm) hints.push(abbrevTerm.abbrevs[0]);
  const zhTerm = S.D.terms.find((t) => t.lang === 'zh' && t.origin === 'transliteration') || S.D.terms.find((t) => t.lang === 'zh');
  if (zhTerm) hints.push(zhTerm.surface);
  const oldTerm = S.D.terms.find((t) => t.lang === 'en' && !(t.abbrevs || []).length && (S.D.edgesByNode.get(t.id) || []).some((e) => e.type === 'renamed_to' && e.source === t.id) && t !== abbrevTerm);
  if (oldTerm) hints.push(oldTerm.surface);
  const hintRow = hints.length ? h('p', { class: 'search-hint' }, 'Try ', hints.map((x, i) => [i ? ', ' : '', h('button', { type: 'button', lang: /[一-鿿]/.test(x) ? 'zh' : null, onclick: () => { input.value = x; input.dispatchEvent(new Event('input')); input.focus(); } }, x)])) : null;
  return h('div', { style: 'display:flex;flex-direction:column;gap:8px' }, wrap, hintRow);
}

/* ---------- hero: Kikuchi-band canvas + term morph ---------- */
function drawKikuchi(canvas) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth;
  const hgt = canvas.clientHeight;
  if (!w || !hgt) return;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(hgt * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, hgt);
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const line = cssVar('--line-strong') || '#999';
  const accent = cssVar('--accent') || '#36c';
  // zone axes: bands cross at a few poles, like an EBSD pattern
  const poles = [[w * 0.78, hgt * 0.42], [w * 0.62, hgt * 0.9], [w * 0.95, hgt * 0.05], [w * 0.5, hgt * 0.15]];
  const L = Math.hypot(w, hgt) * 1.2;
  for (const [px, py] of poles) {
    const n = 4 + Math.floor(rnd() * 3);
    for (let i = 0; i < n; i++) {
      const a = rnd() * Math.PI;
      const bw = 10 + rnd() * 26;
      const dx = Math.cos(a);
      const dy = Math.sin(a);
      const nx = -dy;
      const ny = dx;
      ctx.beginPath();
      ctx.moveTo(px - dx * L + nx * bw / 2, py - dy * L + ny * bw / 2);
      ctx.lineTo(px + dx * L + nx * bw / 2, py + dy * L + ny * bw / 2);
      ctx.lineTo(px + dx * L - nx * bw / 2, py + dy * L - ny * bw / 2);
      ctx.lineTo(px - dx * L - nx * bw / 2, py - dy * L - ny * bw / 2);
      ctx.closePath();
      ctx.globalAlpha = 0.045;
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.globalAlpha = 0.5;
      ctx.strokeStyle = line;
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(px - dx * L + nx * bw / 2, py - dy * L + ny * bw / 2);
      ctx.lineTo(px + dx * L + nx * bw / 2, py + dy * L + ny * bw / 2);
      ctx.moveTo(px - dx * L - nx * bw / 2, py - dy * L - ny * bw / 2);
      ctx.lineTo(px + dx * L - nx * bw / 2, py + dy * L - ny * bw / 2);
      ctx.stroke();
    }
  }
  // fade toward the text on the left
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'destination-out';
  const g = ctx.createLinearGradient(0, 0, w, 0);
  g.addColorStop(0, 'rgba(0,0,0,1)');
  g.addColorStop(0.35, 'rgba(0,0,0,0.92)');
  g.addColorStop(0.75, 'rgba(0,0,0,0.15)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, hgt);
  ctx.globalCompositeOperation = 'source-over';
}

function morphChain() {
  const D = S.D;
  const ren = D.edges.filter((e) => e.type === 'renamed_to' && D.termById.has(e.source) && D.termById.has(e.target));
  const out = new Map();
  const isTarget = new Set(ren.map((e) => e.target));
  for (const e of ren) { if (!out.has(e.source)) out.set(e.source, []); out.get(e.source).push(e); }
  let best = null;
  for (const start of out.keys()) {
    if (isTarget.has(start)) continue;
    const st = D.termById.get(start);
    if (st.lang !== 'en') continue;
    const chain = [{ term: st, year: st.first_year }];
    const seen = new Set([start]);
    let cur = start;
    while (out.has(cur)) {
      const nx = out.get(cur).find((e) => !seen.has(e.target));
      if (!nx) break;
      const t = D.termById.get(nx.target);
      chain.push({ term: t, year: nx.year ?? t.first_year });
      seen.add(nx.target);
      cur = nx.target;
    }
    const score = chain.length * 1e6 + chain.reduce((a, c) => a + (c.term.n_docs || 0), 0);
    if (!best || score > best.score) best = { chain, score };
  }
  if (best) return best.chain;
  const c = D.concepts[0];
  return c ? [{ term: { surface: c.label, abbrevs: [], concept_id: c.id }, year: c.first_year }] : [];
}

function heroMorph(chain) {
  const termEl = h('span', { class: 'morph-term', 'aria-live': 'off' });
  const yearEl = h('span', { class: 'morph-year' });
  const stepsEl = h('div', { class: 'morph-chain' });
  const steps = chain.map((c, i) => {
    const s = h('span', { class: 'step' }, h('span', { class: 'num' }, c.year ?? '—'), h('b', null, (c.term.abbrevs && c.term.abbrevs[0]) || c.term.surface));
    if (i) stepsEl.append(h('span', { class: 'arrow', 'aria-hidden': 'true' }, '→'));
    stepsEl.append(s);
    return s;
  });
  let idx = REDUCED ? chain.length - 1 : 0;
  const setStatic = (i) => {
    termEl.textContent = chain[i] ? chain[i].term.surface : '';
    yearEl.textContent = chain[i] && chain[i].year != null ? chain[i].year : '—';
    steps.forEach((s, j) => s.classList.toggle('on', j === i));
  };
  setStatic(idx);
  const conceptId = chain[0] && chain[0].term.concept_id;
  const caption = chain.length > 1 && conceptId ? h('p', { class: 'muted', style: 'font-size:var(--fs-sm)' },
    `One process, ${chain.length} names. `, h('a', { href: conceptHref(conceptId) }, `See how ${S.D.conceptById.get(conceptId)?.label || 'it'} was renamed →`)) : null;
  if (!REDUCED && chain.length > 1) {
    const glyphs = 'abcdefghijklmnopqrstuvwxyz';
    let raf = 0;
    let timer = 0;
    const animate = (from, to) => {
      const a = chain[from];
      const b = chain[to];
      const target = b.term.surface;
      const y0 = a.year ?? b.year ?? 0;
      const y1 = b.year ?? y0;
      const t0 = performance.now();
      const dur = 1100;
      steps.forEach((s, j) => s.classList.toggle('on', j === to));
      const frame = (now) => {
        const p = Math.min(1, (now - t0) / dur);
        const reveal = Math.floor(p * target.length);
        let html = '';
        for (let i = 0; i < target.length; i++) {
          const ch = target[i];
          if (i < reveal || ch === ' ' || /[^a-z]/i.test(ch)) html += esc(ch);
          else html += `<span class="scr">${glyphs[Math.floor(Math.random() * glyphs.length)]}</span>`;
        }
        termEl.innerHTML = html;
        yearEl.textContent = Math.round(y0 + (y1 - y0) * d3.easeCubicOut(p));
        if (p < 1) raf = requestAnimationFrame(frame);
        else { termEl.textContent = target; yearEl.textContent = b.year ?? '—'; }
      };
      raf = requestAnimationFrame(frame);
    };
    const tick = () => {
      if (!document.hidden) {
        const nx = (idx + 1) % chain.length;
        animate(idx, nx);
        idx = nx;
      }
      timer = setTimeout(tick, idx === chain.length - 1 ? 4200 : 3000);
    };
    timer = setTimeout(tick, 2400);
    onCleanup(() => { clearTimeout(timer); cancelAnimationFrame(raf); });
  }
  return h('div', { style: 'display:flex;flex-direction:column;gap:12px' }, h('div', { class: 'morph-line' }, yearEl, termEl), stepsEl, caption);
}

/* ---------- sparkline ---------- */
function sparkline(c) {
  const D = S.D;
  const [y0, y1] = D.yearExtent;
  const W = 300;
  const H = 44;
  const svg = d3.create('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('preserveAspectRatio', 'none').attr('role', 'img');
  const ts = (D.termsByConcept.get(c.id) || []).filter((t) => t.lang === 'en' && t.counts && Object.keys(t.counts).length);
  const x = d3.scaleLinear().domain([y0, y1]).range([1, W - 1]);
  svg.append('line').attr('x1', 0).attr('x2', W).attr('y1', H - 0.5).attr('y2', H - 0.5).style('stroke', 'var(--line)');
  if (!ts.length) {
    svg.attr('aria-label', 'No English counts yet');
    svg.append('text').attr('x', W / 2).attr('y', H / 2 + 4).attr('text-anchor', 'middle').style('fill', 'var(--faint)').style('font-size', '11px').text('no counts yet');
    return svg.node();
  }
  const years = d3.range(y0, y1 + 1);
  if (ts.length >= 2) {
    const rolling = ts.some((t) => t.share && Object.keys(t.share).length);
    const rows = years.map((y) => {
      const r = { year: y };
      if (rolling) {
        r.ok = ts.some((t) => t.share && t.share[y] != null);
        for (const t of ts) r[t.id] = r.ok ? +((t.share || {})[y] || 0) : 0;
        return r;
      }
      let tot = 0;
      for (const t of ts) { r[t.id] = +(t.counts[y] || 0); tot += r[t.id]; }
      for (const t of ts) r[t.id] = tot ? r[t.id] / tot : 0;
      r.ok = tot > 0;
      return r;
    });
    const series = d3.stack().keys(ts.map((t) => t.id))(rows);
    const y = d3.scaleLinear().domain([0, 1]).range([H - 1, 2]);
    const area = d3.area().defined((d) => d.data.ok).x((d) => x(d.data.year)).y0((d) => y(d[0])).y1((d) => y(d[1])).curve(d3.curveMonotoneX);
    svg.selectAll('path.s').data(series).join('path').attr('class', 's').attr('d', area)
      .style('fill', (s) => D.termColor.get(s.key)).style('opacity', 0.85);
    svg.attr('aria-label', `Share of names over time: ${ts.map((t) => t.surface).join(', ')}`);
  } else {
    const t = ts[0];
    const vals = years.map((yr) => ({ year: yr, v: +(t.counts[yr] || 0) }));
    const y = d3.scaleLinear().domain([0, d3.max(vals, (d) => d.v) || 1]).range([H - 1, 3]);
    const area = d3.area().x((d) => x(d.year)).y0(H - 1).y1((d) => y(d.v)).curve(d3.curveMonotoneX);
    svg.append('path').attr('d', area(vals)).style('fill', D.termColor.get(t.id)).style('opacity', 0.28);
    svg.append('path').attr('d', area.lineY1()(vals)).style('fill', 'none').style('stroke', D.termColor.get(t.id)).style('stroke-width', 1.5);
    svg.attr('aria-label', `Documents per year mentioning ${t.surface}`);
  }
  return svg.node();
}

/* ---------- view: 3D atlas ---------- */
function viewSpace() {
  const D = S.D;
  const st = findingStats();
  const stage = h('div', { class: 'sp-stage' },
    h('div', { class: 'sp-loading' }, h('div', { class: 'loading-bar' }), h('p', null, 'Building the 3D atlas…')));
  const page = h('div', { class: 'sp-page' }, stage);
  let api = null;
  let dead = false;
  onCleanup(() => { dead = true; if (api) api.destroy(); });
  onTheme(() => { if (api) api.onTheme(); });
  const ctx = { D, h, cssVar, REDUCED, conceptHref, langName, taxonomyName, safeSnippet, ORIGIN_LABEL, EDGE_LABEL };
  import('./space.js')
    .then((m) => m.mountSpace(stage, ctx))
    .then((a) => {
      if (dead) { a.destroy(); return; }
      api = a;
      stage.querySelector('.sp-loading')?.remove();
    })
    .catch((err) => {
      console.error(err);
      if (dead) return;
      stage.innerHTML = '';
      stage.append(h('div', { class: 'sp-fail' },
        h('strong', null, err && err.code === 'webgl' ? 'This browser cannot draw 3D graphics (WebGL is off).' : 'The 3D view could not load.'),
        h('span', null, 'The same names and links are in the flat views: '),
        h('span', null, h('a', { href: '#graph' }, 'time-ordered graph'), ' · ', h('a', { href: '#home' }, 'concept cards'), ' · ', h('a', { href: '#findings' }, 'findings'))));
    });

  const tied = st.tied.length;
  page.append(h('div', { class: 'wrap sp-read' },
    h('div', { class: 'sp-read-head' }, h('span', { class: 'eyebrow' }, 'How to read it'),
      h('h2', null, 'Each tag is a name; each cluster or lane is one idea')),
    h('div', { class: 'sp-read-grid' },
      h('div', null, h('h3', null, 'Tags'), h('p', null, 'Filled tags are concepts. Outlined tags are the names used for them: blue for English, orange for Chinese. A bigger tag means more papers use that name. Dashed tags have no counts yet.')),
      h('div', null, h('h3', null, 'Lines'), h('p', null, 'Dots run along each renaming, from the old name to the new one. Orange lines join a Chinese name to its English source. Faint lines are other links (broader, related, needs).')),
      h('div', null, h('h3', null, 'Timeline'), h('p', null, 'Switch to Timeline to put every name at the year it first appears. Amber gates are naming events: standards and new instruments. ',
        tied ? `H1 asks whether renamings switch soon after a gate. In ${st.within3} of ${tied} tested cases the switch came within 3 years.` : 'H1 asks whether renamings switch soon after a gate.',
        ' ', h('a', { href: '#findings' }, 'See the findings →')))),
  ));
  return page;
}

/* ---------- view: home ---------- */
function viewHome() {
  const D = S.D;
  const page = h('div');
  const hero = h('section', { class: 'hero' });
  const canvas = h('canvas', { 'aria-hidden': 'true' });
  const chain = morphChain();
  const nDocs = (D.meta.sources || []).reduce((a, s) => a + (s.n_docs || 0), 0);
  hero.append(canvas, h('div', { class: 'wrap' },
    h('div', { class: 'eyebrow' }, '11-811 Interdisciplinary NLP · Group MLP · Fall 2026'),
    heroMorph(chain),
    h('p', { class: 'hero-pitch' }, 'Materials science keeps renaming the same ideas. This atlas follows each name of a concept across decades and languages, with the papers that used it.',
      h('span', { class: 'muted' }, 'Search a name in English or Chinese, or open a concept card below.')),
    searchBox(),
    h('div', { class: 'statline' },
      h('span', null, h('b', null, fmtInt(D.concepts.length)), ' concepts'),
      h('span', null, h('b', null, fmtInt(D.terms.length)), ' names'),
      h('span', null, h('b', null, fmtInt(D.edges.length)), ' links'),
      h('span', null, h('b', null, fmtInt(Object.keys(D.meta.languages || {}).length || new Set(D.terms.map((t) => t.lang)).size)), ' languages'),
      nDocs ? h('span', null, h('b', null, fmtInt(nDocs)), ' documents') : null)));
  page.append(hero);
  requestAnimationFrame(() => drawKikuchi(canvas));
  onResize(() => drawKikuchi(canvas));
  onTheme(() => drawKikuchi(canvas));

  const body = h('div', { class: 'wrap page' });
  page.append(body);
  const kf = keyFindings();
  if (kf) body.append(kf);
  const letters = [...new Set(D.concepts.map((c) => (c.taxonomy && c.taxonomy.primary ? String(c.taxonomy.primary).split('.')[0] : null)).filter(Boolean))].sort();
  const langs = [...new Set(D.terms.map((t) => t.lang).filter(Boolean))].sort((a, b) => (a === 'en' ? -1 : b === 'en' ? 1 : a.localeCompare(b)));
  const grid = h('div', { class: 'grid', id: 'concept-grid' });
  const countEl = h('span', { class: 'muted', style: 'font-size:var(--fs-sm)' });
  const paintGrid = () => {
    grid.innerHTML = '';
    const list = D.concepts.filter((c) => {
      const L = c.taxonomy && c.taxonomy.primary ? String(c.taxonomy.primary).split('.')[0] : null;
      if (S.home.domain && L !== S.home.domain) return false;
      if (S.home.lang && !(D.termsByConcept.get(c.id) || []).some((t) => t.lang === S.home.lang)) return false;
      return true;
    }).sort((a, b) => (a.first_year ?? 9999) - (b.first_year ?? 9999));
    countEl.textContent = `${list.length} of ${D.concepts.length} concepts, oldest first`;
    if (!list.length) grid.append(h('div', { class: 'empty grid-empty' }, h('strong', null, 'No concept matches these filters.'), 'Clear a filter to see more cards.'));
    for (const c of list) grid.append(conceptCard(c));
  };
  const chipRow = (items, current, set, labelFn, dotFn, titleFn) => {
    const row = h('div', { class: 'chips' });
    const mk = (val, label, dot, title) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(current() === val), title,
      onclick: () => { set(val); row.querySelectorAll('.chip').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.val === String(val)))); paintGrid(); },
      'data-val': String(val) }, dot ? h('span', { class: 'dot', style: `background:${dot}` }) : null, label);
    row.append(mk(null, 'All'));
    for (const it of items) row.append(mk(it, labelFn(it), dotFn ? dotFn(it) : null, titleFn ? titleFn(it) : null));
    return row;
  };
  body.append(h('div', { class: 'section-title' }, h('h2', null, 'Concept cards'),
    h('p', null, 'Each card is one idea and every name it has carried. With one English name, the strip shows papers per year. With several, it shows each name\'s share (3-year rolling, colours as on the concept page). All strips share one time axis, ', h('span', { class: 'num' }, D.yearExtent[0]), '–', h('span', { class: 'num' }, D.yearExtent[1]), '.')));
  body.append(h('div', { class: 'filters' },
    letters.length ? h('div', { class: 'filter-group' }, h('span', { class: 'eyebrow' }, 'Domain'),
      chipRow(letters, () => S.home.domain, (v) => { S.home.domain = v; }, (L) => `${L} · ${domainShort(L) || L}`, null, (L) => (D.meta.taxonomy || {})[L] || L)) : null,
    langs.length > 1 ? h('div', { class: 'filter-group' }, h('span', { class: 'eyebrow' }, 'Has a name in'),
      chipRow(langs, () => S.home.lang, (v) => { S.home.lang = v; }, (l) => langName(l), (l) => langColor(l))) : null,
    h('div', { class: 'filter-group', style: 'margin-left:auto;align-self:flex-end' }, countEl)));
  body.append(grid);
  paintGrid();
  if (!D.concepts.length) grid.append(h('div', { class: 'empty grid-empty' }, h('strong', null, 'No concepts yet.'), 'concepts.json is empty or missing. Run the pipeline export to fill this page.'));
  return page;
}

function conceptCard(c) {
  const D = S.D;
  const ts = D.termsByConcept.get(c.id) || [];
  const code = c.taxonomy && c.taxonomy.primary;
  const shown = ts.slice(0, 6);
  return h('a', { class: 'ccard', href: conceptHref(c.id) },
    h('div', { class: 'ccard-top' }, h('h3', null, c.label || c.id), c.status === 'llm' ? h('span', { class: 'pill', title: 'concept added by the LLM expansion, not yet reviewed' }, 'LLM') : null,
      code ? h('span', { class: 'pill', title: taxonomyName(code) }, code) : null),
    h('div', { class: 'terms' }, shown.map((t) => h('span', null, h('i', { class: 'dot', style: `background:${langColor(t.lang)}` }), h('span', { lang: langAttr(t.lang) }, t.surface))),
      ts.length > shown.length ? h('span', null, `+${ts.length - shown.length} more`) : null),
    sparkline(c),
    h('div', { class: 'ccard-foot' }, h('span', null, c.first_year ? `since ${c.first_year}` : 'no corpus years yet'), h('span', null, `${fmtInt(c.n_docs ?? 0)} docs`)));
}

/* ---------- view: concept ---------- */
function viewConcept(route) {
  const D = S.D;
  const c = D.byKey.get(route.key);
  const page = h('div', { class: 'wrap page' });
  if (!c) {
    page.append(h('a', { class: 'backlink', href: '#home' }, '← All concepts'),
      h('div', { class: 'empty' }, h('strong', null, 'This concept is not in the data.'), 'The link may point to a concept that was renamed or removed. Go back to the atlas and search for it by name.'));
    return page;
  }
  const ts = D.termsByConcept.get(c.id) || [];
  const code = c.taxonomy && c.taxonomy.primary;
  const facets = Object.entries(c.facets || {}).filter(([, v]) => Array.isArray(v) && v.length);
  const evYears = new Set(c.events || []);
  const events = (D.meta.events || []).filter((e) => evYears.has(e.year) || (e.concepts || []).includes(c.id));

  // header
  const head = h('div', { class: 'concept-head' },
    h('div', { class: 'title' },
      h('a', { class: 'backlink', href: '#home' }, '← All concepts'),
      h('div', { class: 'eyebrow' }, [code, taxonomyName(code)].filter(Boolean).join(' · ') || 'Unclassified'),
      h('h1', null, c.label || c.id),
      c.definition ? h('p', { class: 'def' }, c.definition) : null,
      facets.length ? h('dl', { class: 'facets' }, facets.map(([k, v]) => h('div', null, h('dt', null, k.replace(/_/g, ' ')), h('dd', null, v.join(', '))))) : null,
      (c.taxonomy && c.taxonomy.secondary && c.taxonomy.secondary.length) ? h('p', { class: 'muted', style: 'font-size:var(--fs-sm)' }, 'Also: ', c.taxonomy.secondary.map((s) => `${s} ${taxonomyName(s)}`).join('; ')) : null),
    h1Box(c, events));
  page.append(head);

  // chart
  const langsWithCounts = [...new Set(ts.filter((t) => t.counts && Object.keys(t.counts).length).map((t) => t.lang))];
  if (!langsWithCounts.includes(S.concept.lang)) S.concept.lang = langsWithCounts.includes('en') ? 'en' : langsWithCounts[0] || 'en';
  const chartBox = h('div');
  const legend = h('div', { class: 'legend' });
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Chart measure' });
  const modes = [['share', 'Share'], ['count', 'Count'], ['rate', 'Per 1k docs']];
  let chart = null;
  for (const [m, label] of modes) {
    seg.append(h('button', { type: 'button', 'aria-pressed': String(S.concept.mode === m), onclick: (ev) => {
      S.concept.mode = m;
      seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === ev.currentTarget)));
      if (chart) chart.update(m);
    } }, label));
  }
  const langSel = langsWithCounts.length > 1 ? h('select', { class: 'select', id: 'concept-lang', 'aria-label': 'Language', onchange: (ev) => { S.concept.lang = ev.target.value; drawChart(); } },
    langsWithCounts.map((l) => h('option', { value: l, selected: l === S.concept.lang ? true : null }, langName(l)))) : null;
  const drawChart = () => {
    chartBox.innerHTML = '';
    legend.innerHTML = '';
    chart = conceptChart(chartBox, c, ts, S.concept.lang, events);
    if (chart) {
      for (const t of chart.terms) legend.append(h('span', null, h('i', { style: `background:${D.termColor.get(t.id)}` }), h('span', { lang: langAttr(t.lang) }, t.surface), t.abbrevs && t.abbrevs.length ? h('span', { class: 'muted' }, `(${t.abbrevs[0]})`) : null));
    }
  };
  page.append(h('section', { class: 'panel' },
    h('div', { class: 'panel-head' }, h('div', { class: 'section-title' }, h('h2', null, 'How the names compete'),
      h('p', null, 'Share is each name\'s fraction of the concept\'s papers, on 3-year rolling counts. Grey bands are years with fewer than 3 papers. Dashed lines mark events that may trigger a renaming (H1).')),
    h('div', { class: 'controls' }, seg, langSel)),
    chartBox, legend));
  requestAnimationFrame(drawChart);
  onResize(drawChart);

  // term table
  const rows = ts.map((t) => h('tr', null,
    h('td', null, h('div', { class: 'term-cell' }, h('span', null, h('i', { class: 'dot', style: `background:${D.termColor.get(t.id)};margin-right:6px` }), h('span', { lang: langAttr(t.lang), style: 'font-weight:600' }, t.surface)),
      (t.variants || []).length ? h('span', { class: 'sub' }, `also: ${t.variants.join('; ')}`) : null)),
    h('td', { class: 'mono' }, (t.abbrevs || []).join(', ') || '–'),
    h('td', null, h('span', { class: 'dot', style: `background:${langColor(t.lang)};margin-right:6px` }), langName(t.lang)),
    h('td', null, t.romanization || t.gloss_en ? h('div', { class: 'term-cell' }, t.romanization ? h('span', null, t.romanization) : null, t.gloss_en ? h('span', { class: 'sub' }, `“${t.gloss_en}”`) : null) : '–'),
    h('td', null, ORIGIN_LABEL[t.origin] || t.origin || '–'),
    h('td', { class: 'num' }, t.first_year ?? '–'),
    h('td', { class: 'num' }, t.peak_year ?? '–'),
    h('td', { class: 'num' }, t.last_year ?? '–'),
    h('td', { class: 'num' }, fmtInt(t.n_docs ?? null))));
  page.append(h('section', { class: 'panel' },
    h('div', { class: 'panel-head' }, h('h2', null, 'Names'), h('p', null, 'Years and counts come from the corpus. A name with no years has been listed but not yet found in any document.')),
    ts.length ? h('div', { class: 'table-scroll' }, h('table', { class: 'data' },
      h('thead', null, h('tr', null, ['Name', 'Abbrev.', 'Language', 'Pinyin / gloss', 'Origin'].map((x) => h('th', null, x)), ['First', 'Peak', 'Last', 'Docs'].map((x) => h('th', { class: 'num' }, x)))),
      h('tbody', null, rows))) : h('div', { class: 'empty' }, 'No names recorded for this concept.')));

  // examples + relations
  const exs = [];
  for (const t of ts) for (const ex of t.examples || []) exs.push({ ...ex, term: t });
  exs.sort((a, b) => (a.year ?? 0) - (b.year ?? 0));
  const exEl = exs.length ? h('div', { class: 'examples' }, exs.slice(0, 10).map((ex) => h('div', { class: 'example' },
    ex.doi ? h('a', { class: 'ex-title', href: `https://doi.org/${encodeURI(ex.doi)}`, target: '_blank', rel: 'noopener' }, ex.title || ex.doi) : h('span', { class: 'ex-title' }, ex.title || ex.doc_id),
    h('div', { class: 'ex-meta' }, h('span', null, ex.year ?? 'n.d.'), h('span', { lang: langAttr(ex.term.lang) }, ex.term.surface), ex.doi ? h('span', null, ex.doi) : null),
    ex.snippet ? h('p', { class: 'ex-snip', html: safeSnippet(ex.snippet) }) : null)))
    : h('div', { class: 'empty' }, 'No example papers yet. They appear once the matcher has found this concept in the corpus.');

  const nodeIds = new Set([c.id, ...ts.map((t) => t.id)]);
  const rels = D.edges.filter((e) => nodeIds.has(e.source) || nodeIds.has(e.target));
  const relEl = rels.length ? h('div', { class: 'relations' }, rels.map((e) => relationRow(e, c.id))) : h('div', { class: 'empty' }, 'No links recorded for this concept yet.');
  page.append(h('div', { class: 'two-col' },
    h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h2', null, 'Evidence')), exEl),
    h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h2', null, 'Links')), relEl)));
  return page;
}

function nodeChip(id, homeConcept) {
  const t = S.D.termById.get(id);
  const cid = nodeConcept(id);
  const label = nodeLabel(id);
  const inner = [h('span', { lang: t ? langAttr(t.lang) : null, style: 'font-weight:600' }, label), t && t.lang !== 'en' ? h('span', { class: 'muted' }, ` ${t.lang}`) : null];
  if (cid && cid !== homeConcept) return h('a', { href: conceptHref(cid) }, inner);
  return h('span', null, inner);
}
function relationRow(e, homeConcept) {
  const arrow = UNDIRECTED.has(e.type) ? '↔' : '→';
  return h('div', { class: 'rel' },
    nodeChip(e.source, homeConcept), h('span', { class: 'arrow', 'aria-hidden': 'true' }, arrow), nodeChip(e.target, homeConcept),
    h('span', { class: `pill type-${e.type}`, title: (S.D.meta.relation_types || {})[e.type] || '' }, EDGE_LABEL[e.type] || e.type),
    e.year ? h('span', { class: 'pill num' }, e.year) : null,
    isNum(e.confidence) && !(e.provenance === 'seed' && e.confidence === 1) ? h('span', { class: 'pill num', title: 'confidence' }, `${Math.round(e.confidence * 100)}%`) : null,
    e.provenance && e.provenance !== 'seed' ? h('span', { class: 'pill', title: 'how this link was found' }, e.provenance) : null,
    e.review && e.review !== 'unreviewed' ? h('span', { class: `pill review-${e.review}`, title: 'annotation' }, `reviewed: ${e.review}`) : null,
    e.note ? h('span', { class: 'note' }, e.note) : null);
}

function h1Box(c, events) {
  const D = S.D;
  const box = h('aside', { class: 'panel h1-box' }, h('span', { class: 'eyebrow' }, 'H1 · Wave test'));
  const h1 = c.h1;
  if (h1 && isNum(h1.crossover_year)) {
    const from = D.termById.get(h1.from);
    const to = D.termById.get(h1.to);
    box.append(h('div', { class: 'big' }, h1.crossover_year),
      h('p', null, to && from ? [h('b', null, to.surface), ' overtook ', h('b', null, from.surface), ' in the corpus.'] : 'Year the newer name overtook the older one.'));
    if (h1.change_points && h1.change_points.length) box.append(h('p', null, 'Change points: ', h('span', { class: 'mono' }, h1.change_points.join(', '))));
  } else {
    box.append(h('p', null, 'No competing English names here yet, so there is no crossover to test.'));
  }
  if (events.length) box.append(h('div', { style: 'display:flex;flex-direction:column;gap:4px;margin-top:4px' }, events.map((e) => h('p', null, h('span', { class: 'mono', style: 'color:var(--fg)' }, e.year), ` ${e.label}`, e.detail ? h('span', null, ` · ${e.detail}`) : null))));
  box.append(h('p', null, `${fmtInt(c.n_docs ?? 0)} documents · first seen ${c.first_year ?? '–'} · languages: ${(c.languages || []).map(langName).join(', ') || '–'}`));
  return box;
}

function conceptChart(container, c, allTerms, lang, events) {
  const D = S.D;
  const ts = allTerms.filter((t) => t.lang === lang && t.counts && Object.keys(t.counts).length);
  if (!ts.length) {
    container.append(h('div', { class: 'empty' }, h('strong', null, 'No yearly counts for this concept yet.'), lang && lang !== 'en' ? `The ${langName(lang)} corpus has not been counted yet.` : 'The matcher has not found these names in the corpus.'));
    return null;
  }
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const t of ts) for (const y of Object.keys(t.counts)) { y0 = Math.min(y0, +y); y1 = Math.max(y1, +y); }
  y0 = Math.max(y0, D.yearExtent[0]);
  y1 = Math.min(Math.max(y1, y0 + 2), D.yearExtent[1]);
  const years = d3.range(y0, y1 + 1);
  const docs = (D.meta.docs_per_year || {})[lang] || {};
  const totals = years.map((y) => ts.reduce((a, t) => a + (+(t.counts[y] || 0)), 0));
  const rolling = ts.some((t) => t.share && Object.keys(t.share).length);
  const shareOk = years.map((yr, i) => (rolling ? ts.some((t) => t.share && t.share[yr] != null) : totals[i] > 0));
  const val = (t, y, i, mode) => {
    const n = +(t.counts[y] || 0);
    if (mode === 'count') return n;
    if (mode === 'rate') {
      if (t.rate && t.rate[y] != null) return +t.rate[y];
      return docs[y] ? (n / docs[y]) * 1000 : 0;
    }
    if (rolling) return t.share && t.share[y] != null ? +t.share[y] : 0;
    return totals[i] ? n / totals[i] : 0;
  };
  const W = Math.max(300, container.clientWidth || 600);
  const H = W < 560 ? 250 : 320;
  const m = { t: 40, r: 14, b: 28, l: 46 };
  const x = d3.scaleLinear().domain([y0, y1]).range([m.l, W - m.r]);
  const y = d3.scaleLinear().range([H - m.b, m.t]);
  const svg = d3.select(container).append('svg').attr('class', 'chart').attr('viewBox', `0 0 ${W} ${H}`).attr('width', W).attr('height', H)
    .attr('role', 'img').attr('aria-label', `${c.label}: names over time, ${langName(lang)}`);
  const gGrid = svg.append('g').attr('class', 'grid');
  const gBand = svg.append('g');
  const gArea = svg.append('g');
  const gLine = svg.append('g');
  const gx = svg.append('g').attr('class', 'axis').attr('transform', `translate(0,${H - m.b})`);
  const gy = svg.append('g').attr('class', 'axis').attr('transform', `translate(${m.l},0)`);
  gx.call(d3.axisBottom(x).ticks(Math.max(3, Math.floor(W / 90))).tickFormat(d3.format('d')).tickSizeOuter(0));

  // events
  const evs = events.filter((e) => e.year >= y0 && e.year <= y1).sort((a, b) => a.year - b.year);
  const gEv = svg.append('g');
  let lastX = -1e9;
  let level = 0;
  for (const e of evs) {
    const ex = x(e.year);
    level = ex - lastX < 96 ? (level + 1) % 2 : 0;
    lastX = ex;
    const g = gEv.append('g').attr('class', 'event');
    g.append('line').attr('x1', ex).attr('x2', ex).attr('y1', m.t - 6 - level * 13).attr('y2', H - m.b);
    const anchor = ex > W - 110 ? 'end' : 'start';
    g.append('text').attr('x', ex + (anchor === 'end' ? -4 : 4)).attr('y', m.t - 10 - level * 13).attr('text-anchor', anchor).text(`${e.year} ${e.label}`);
  }
  const gCross = svg.append('g');
  const hover = svg.append('line').attr('class', 'hover-line').attr('y1', m.t).attr('y2', H - m.b).style('opacity', 0);

  const keys = ts.map((t) => t.id);
  const series = (mode) => {
    const rows = years.map((yr, i) => { const r = { year: yr }; for (const t of ts) r[t.id] = val(t, yr, i, mode); return r; });
    if (mode === 'rate') {
      return keys.map((k) => { const s = rows.map((r) => { const p = [0, r[k]]; p.data = r; return p; }); s.key = k; return s; });
    }
    return d3.stack().keys(keys)(rows);
  };
  let current = null;
  let currentMode = null;
  const okAt = (d) => currentMode !== 'share' || shareOk[d.data.year - y0];
  const area = d3.area().defined(okAt).x((d) => x(d.data.year)).y0((d) => y(d[0])).y1((d) => y(d[1])).curve(d3.curveMonotoneX);
  const line = d3.line().x((d) => x(d.data.year)).y((d) => y(d[1])).curve(d3.curveMonotoneX);
  const fmt = (mode, v) => (mode === 'share' ? `${Math.round(v * 100)}%` : mode === 'rate' ? `${v.toFixed(1)} /1k` : fmtInt(Math.round(v)));

  const update = (mode) => {
    currentMode = mode;
    current = series(mode);
    const max = mode === 'share' ? 1 : (d3.max(current, (s) => d3.max(s, (d) => d[1])) || 1);
    y.domain([0, mode === 'share' ? 1 : max * 1.08]).nice();
    const yfmt = mode === 'share' ? d3.format('.0%') : d3.format('~s');
    const dur = REDUCED ? 0 : 650;
    gy.transition().duration(dur).call(d3.axisLeft(y).ticks(5).tickFormat(yfmt).tickSizeOuter(0));
    gGrid.transition().duration(dur).call(d3.axisLeft(y).ticks(5).tickSize(-(W - m.l - m.r)).tickFormat('')).attr('transform', `translate(${m.l},0)`);
    gArea.selectAll('path').data(current, (s) => s.key).join(
      (en) => en.append('path').attr('d', area).style('fill', (s) => D.termColor.get(s.key)).style('opacity', 0),
      (up) => up, (ex) => ex.remove())
      .transition().duration(dur).attr('d', area).style('opacity', mode === 'rate' ? 0.14 : 0.86);
    gLine.selectAll('path').data(current, (s) => s.key).join(
      (en) => en.append('path').attr('d', line).style('fill', 'none').style('stroke', (s) => D.termColor.get(s.key)).style('stroke-width', 2).style('opacity', 0),
      (up) => up, (ex) => ex.remove())
      .transition().duration(dur).attr('d', line).style('opacity', mode === 'rate' ? 1 : 0);
    gBand.selectAll('*').remove();
    if (mode === 'share') {
      const runs = [];
      years.forEach((yr, i) => {
        if (shareOk[i]) return;
        const last = runs[runs.length - 1];
        if (last && last[1] === yr - 1) last[1] = yr; else runs.push([yr, yr]);
      });
      for (const [a, b] of runs) {
        const xa = Math.max(m.l, x(a - 0.5));
        const xb = Math.min(W - m.r, x(b + 0.5));
        gBand.append('rect').attr('x', xa).attr('y', m.t).attr('width', Math.max(0, xb - xa)).attr('height', H - m.t - m.b).attr('class', 'thin-band');
        if (xb - xa > 74) gBand.append('text').attr('class', 'thin-label').attr('x', (xa + xb) / 2).attr('y', (m.t + H - m.b) / 2).attr('text-anchor', 'middle').text('too few papers');
      }
    }
    gCross.selectAll('*').remove();
    const cy = c.h1 && c.h1.crossover_year;
    if (mode === 'share' && isNum(cy) && cy >= y0 && cy <= y1) {
      const cx = x(cy);
      gCross.append('path').attr('d', d3.symbol(d3.symbolDiamond, 64)()).attr('transform', `translate(${cx},${H - m.b})`).style('fill', 'var(--fg)');
      gCross.append('text').attr('x', cx + 7).attr('y', H - m.b - 7).style('fill', 'var(--fg)').style('font-family', 'var(--font-body)').style('font-weight', 600)
        .style('paint-order', 'stroke').style('stroke', 'var(--surface)').style('stroke-width', 3).style('stroke-linejoin', 'round').text(`crossover ${cy}`);
    }
  };
  update(S.concept.mode);

  svg.append('rect').attr('x', m.l).attr('y', m.t).attr('width', W - m.l - m.r).attr('height', H - m.t - m.b).style('fill', 'transparent')
    .on('pointermove', (ev) => {
      const [px] = d3.pointer(ev);
      const yr = Math.round(x.invert(px));
      const i = yr - y0;
      if (i < 0 || i >= years.length) return;
      hover.attr('x1', x(yr)).attr('x2', x(yr)).style('opacity', 1);
      if (currentMode === 'share' && !shareOk[i]) { tip.show(`<div class="tt-title">${yr}</div><div class="tt-row"><span>Fewer than 3 papers in this 3-year window, so no share is shown.</span></div>`, ev); return; }
      const vals = current.map((s) => ({ t: D.termById.get(s.key), v: s[i][1] - (currentMode === 'rate' ? 0 : s[i][0]) })).sort((a, b) => b.v - a.v);
      tip.show(`<div class="tt-title">${yr}</div>${vals.map((d) => `<div class="tt-row"><span><i class="dot" style="background:${D.termColor.get(d.t.id)};margin-right:6px"></i>${esc(d.t.surface)}</span><span>${fmt(currentMode, d.v)}</span></div>`).join('')}`, ev);
    })
    .on('pointerleave', () => { hover.style('opacity', 0); tip.hide(); });
  return { update, terms: ts };
}

/* ---------- findings (H1 + time-model scorecard) ---------- */
function periodLabel(id) {
  const D = S.D;
  return (D.periodById.get(id) && D.periodById.get(id).label) || (D.drift && D.drift.model && D.drift.model.period_labels && D.drift.model.period_labels[id]) || id;
}
function tokLabel(tk) {
  const D = S.D;
  return (D.drift && D.drift.terms[tk] && D.drift.terms[tk].label) || tokText(tk);
}
const provOf = (x) => (x && x.provenance) || 'seed';
const inSeedSet = (x) => S.seedSet === 'all' || provOf(x) === S.seedSet;
function hasLLMPairs() {
  return S.D.concepts.some((c) => (c.h1_all || []).some((r) => provOf(r) === 'llm'));
}
function h1Pairs() {
  const out = [];
  for (const c of S.D.concepts) for (const r of c.h1_all || []) if (inSeedSet(r)) out.push({ ...r, c });
  return out;
}
function bestAnalogies() {
  const D = S.D;
  if (!D.drift) return [];
  const periods = (D.drift.model && D.drift.model.periods) || [];
  const pi = (p) => periods.indexOf(p);
  const best = new Map();
  for (const a of D.drift.analogies || []) {
    if (!a.expected || !isNum(a.hit_rank) || pi(a.to_period) >= pi(a.from_period) || !inSeedSet(a)) continue;
    const k = `${a.query}>${a.expected}`;
    if (!best.has(k) || a.hit_rank < best.get(k).hit_rank) best.set(k, a);
  }
  return [...best.values()].sort((x, y) => x.hit_rank - y.hit_rank);
}
function findingStats() {
  const pairs = h1Pairs().filter((r) => r.testable);
  const tied = pairs.filter((r) => isNum(r.gap_years));
  const within3 = tied.filter((r) => Math.abs(r.gap_years) <= 3).length;
  const med = tied.length ? d3.median(tied, (r) => Math.abs(r.gap_years)) : null;
  const m = (S.D.drift && S.D.drift.model) || {};
  const ev = (S.seedSet === 'all' ? m.analogy_eval : (m.analogy_eval_by_provenance || {})[S.seedSet]) || null;
  return { pairs, tied, within3, med, ev };
}
function openAnalogy(a) {
  S.drift.query = a.query;
  S.drift.period = a.to_period;
  if (S.D.drift && S.D.drift.terms[a.query]) S.drift.term = a.query;
  S.drift.focusAnalogy = true;
}
function termName(id) { const t = S.D.termById.get(id); return t ? t.surface : String(id || '').replace(/^t\.\w+\./, '').replace(/_/g, ' '); }

function keyFindings() {
  const D = S.D;
  const st = findingStats();
  // only a testable pair (at least 10 papers for each name), the same rule as the findings table
  const shown = (c) => c.h1 && isNum(c.h1.crossover_year) && (c.h1_all || []).some((r) => r.testable && r.from === c.h1.from && r.to === c.h1.to);
  const lp = D.concepts.find((c) => c.id === 'c.lpbf' && shown(c)) || D.concepts.find(shown);
  const top = bestAnalogies()[0];
  const tiles = [];
  if (lp) tiles.push(h('a', { class: 'kf', href: conceptHref(lp.id) }, h('span', { class: 'kf-big' }, lp.h1.crossover_year),
    h('span', { class: 'kf-text' }, h('b', null, termName(lp.h1.to)), ' overtook ', h('b', null, termName(lp.h1.from)), ' in the papers.')));
  if (st.tied.length) tiles.push(h('a', { class: 'kf', href: '#findings' }, h('span', { class: 'kf-big' }, `${st.within3}/${st.tied.length}`),
    h('span', { class: 'kf-text' }, 'renamings tied to a standard or instrument switched within 3 years of that event.')));
  if (top) tiles.push(h('a', { class: 'kf', href: '#drift', onclick: () => openAnalogy(top) }, h('span', { class: 'kf-big' }, `#${top.hit_rank}`),
    h('span', { class: 'kf-text' }, 'Asked what ', h('b', null, tokLabel(top.query)), ` was called in ${periodLabel(top.to_period)}, the time model answers `, h('b', null, tokLabel(top.expected)), '.')));
  if (!tiles.length) return null;
  return h('section', { class: 'kf-band' },
    h('div', { class: 'kf-head' }, h('span', { class: 'eyebrow' }, 'Key findings'), h('a', { href: '#findings' }, 'All findings →')),
    h('div', { class: 'kf-row' }, tiles));
}

function viewFindings() {
  const D = S.D;
  const page = h('div', { class: 'wrap page' });
  const st = findingStats();
  const nDocs = (D.meta.sources || []).reduce((a, s) => a + (s.n_docs || 0), 0);
  page.append(h('div', { class: 'section-title' }, h('h2', null, 'Findings'),
    h('p', null, ((D.meta.sources || [])[0] || {}).id === 'zh'
      ? `What the pipeline finds in ${fmtInt(nDocs)} Chinese papers (${corpusPhrase()}). The English–Chinese comparison (H2) is under Languages.`
      : `What the pipeline finds in ${fmtInt(nDocs)} English papers (${corpusPhrase()}).${S.corpora.some((c) => c.h2_reference) ? ' The English–Chinese comparison (H2) is under Languages, on the Chinese corpus.' : ' The Chinese comparison (H2) and the extraction-quality study (H3) need data that is not in yet.'}`)));
  if (hasLLMPairs()) {
    const opts = [['all', 'All renamings'], ['seed', 'Expert list'], ['llm', 'LLM-added']];
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Seed list' }, opts.map(([v, label]) => h('button', {
      type: 'button', 'aria-pressed': String(S.seedSet === v),
      onclick: () => {
        S.seedSet = v;
        try { localStorage.setItem('atlas-seedset', v); } catch (e) { /* ignore */ }
        const y = window.scrollY; S.lastRoute = null; render(); window.scrollTo(0, y);
      } }, label)));
    page.append(h('div', { class: 'seed-filter' }, h('span', { class: 'muted' }, 'Seed list'), seg,
      h('span', { class: 'muted seed-note' }, S.seedSet === 'llm'
        ? 'Renamings proposed and checked by an LLM, kept only if both names occur in the corpora. Not yet reviewed by the team.'
        : S.seedSet === 'seed' ? 'The hand-written seed list.' : 'Hand-written list plus LLM-added renamings.')));
  }
  const kpi = (big, label, sub) => h('div', { class: 'kpi' }, h('div', { class: 'kpi-big' }, big), h('div', { class: 'kpi-label' }, label), sub ? h('div', { class: 'kpi-sub' }, sub) : null);
  const ev = st.ev;
  page.append(h('div', { class: 'kpis' },
    kpi(fmtInt(st.pairs.length), 'renamings with enough papers to test', 'At least 10 papers for each name.'),
    kpi(`${st.within3} of ${st.tied.length}`, 'switched within 3 years of a related event', 'Events: standards and new instruments tied to the concept.'),
    kpi(st.med != null ? `${st.med} yr` : '–', 'median gap between event and switch', 'Switch = detected change point in the share curve.'),
    ev ? kpi(`${ev.hits_at_10} of ${ev.n}`, 'checks where the time model puts the linked name in its top 10', `Rank 1 in ${ev.hits_at_1}. Median rank ${ev.median_rank}.`) : null));

  // H1
  const pairs = st.pairs.slice().sort((a, b) => (isNum(a.gap_years) ? 0 : 1) - (isNum(b.gap_years) ? 0 : 1)
    || ((a.nearest_event || {}).year || 0) - ((b.nearest_event || {}).year || 0)
    || (a.change_year || 0) - (b.change_year || 0));
  const strip = h('div', { class: 'gap-strip' });
  const h1Panel = h('section', { class: 'panel' },
    h('div', { class: 'panel-head' }, h('div', { class: 'section-title' }, h('h3', null, 'H1 · Do names change in waves tied to events?'),
      h('p', null, 'For each renaming with a related event, the dot shows how many years separate the event from the change point, the year the new name\'s share jumps most. Negative means the switch started before the event.'))),
    strip);
  page.append(h1Panel);
  const drawStrip = () => { strip.innerHTML = ''; drawGapStrip(strip, st.tied); };
  requestAnimationFrame(drawStrip);
  onResize(drawStrip);

  const cards = pairs.map((r) => {
    const ev1 = r.nearest_event && isNum(r.nearest_event.year) ? r.nearest_event : null;
    const gap = isNum(r.gap_years) ? `${r.gap_years > 0 ? '+' : ''}${r.gap_years} yr` : null;
    return h('a', { class: 'h1-card', href: conceptHref(r.concept_id) },
      h('div', { class: 'h1-card-top' }, h('span', { class: 'h1-old' }, termName(r.from)), h('span', { class: 'arrow' }, '→'), h('span', { class: 'h1-new' }, termName(r.to)),
        provOf(r) === 'llm' ? h('span', { class: 'pill', title: 'added by the LLM expansion, not yet reviewed' }, 'LLM') : null),
      h1Mini(r),
      h('div', { class: 'h1-facts' },
        h('span', null, 'change point ', h('b', null, r.change_year ?? '–')),
        h('span', null, 'over 50% ', h('b', null, r.crossover_year ?? 'not yet')),
        h('span', null, `${fmtInt(r.n_old)} → ${fmtInt(r.n_new)} papers`)),
      h('div', { class: 'h1-event' }, ev1 ? [h('span', { class: 'ev-dot' }), `${ev1.year} ${ev1.label}`, gap ? h('b', null, ` · gap ${gap}`) : null] : h('span', { class: 'muted' }, 'No related event in our list')));
  });
  page.append(h('section', { class: 'panel' },
    h('div', { class: 'panel-head' }, h('div', { class: 'section-title' }, h('h3', null, 'Every testable renaming'),
      h('p', null, 'Line: share of papers that use the new name, on 3-year rolling counts. Dashed: 50%. Orange: related event. Diamond: the year the new name passed 50% and stayed there. Triangle: change point. Click a panel to open the concept.'))),
    h('div', { class: 'h1-grid' }, cards)));

  // time model
  const best = bestAnalogies();
  const tm = h('section', { class: 'panel' },
    h('div', { class: 'panel-head' }, h('div', { class: 'section-title' }, h('h3', null, 'Time model · Can it find the linked name by itself?'),
      h('p', null, 'For every renaming or synonym in the seed list, one name\'s vector is carried into another period and the model ranks every word there by similarity. Rank 1 means the linked name is the closest of 4,700 to 13,900 words. The model never sees the seed links; they are used only for scoring.'))));
  if (ev) {
    const segs = [['rank 1', ev.hits_at_1, 'var(--accent)'], ['rank 2–10', ev.hits_at_10 - ev.hits_at_1, 'color-mix(in srgb, var(--accent) 62%, var(--surface))'],
      ['rank 11–100', ev.hits_at_100 - ev.hits_at_10, 'color-mix(in srgb, var(--accent) 30%, var(--surface))'], ['beyond 100', ev.n - ev.hits_at_100, 'var(--surface-2)']];
    tm.append(h('div', { class: 'rank-bar', role: 'img', 'aria-label': segs.map((s) => `${s[0]}: ${s[1]}`).join(', ') },
      segs.map(([l, n, c]) => h('span', { style: `flex-grow:${n};background:${c}`, title: `${l}: ${n}` }, n / ev.n > 0.1 ? String(n) : ''))),
    h('div', { class: 'legend' }, segs.map(([l, n, c]) => h('span', null, h('i', { style: `background:${c};border:1px solid var(--line)` }), `${l} · ${n}`)), h('span', { class: 'muted' }, `${ev.n} checks, both directions`)));
  }
  if (best.length) {
    tm.append(h('h4', { class: 'sub-h' }, 'Best result per renaming, newer name searched in an older period'),
      h('div', { class: 'arows' }, best.slice(0, 12).map((a) => h('a', { class: `arow${a.hit_rank <= 10 ? ' good' : ''}`, href: '#drift', onclick: () => openAnalogy(a) },
        h('span', { class: 'known-rank' }, `#${a.hit_rank}`),
        h('span', { class: 'arow-q' }, h('b', null, tokLabel(a.query)), h('span', { class: 'muted' }, ` in ${periodLabel(a.to_period)}`)),
        h('span', { class: 'arrow' }, '→'),
        h('span', { class: 'arow-a' }, tokLabel(a.expected))))),
      h('p', { class: 'muted', style: 'font-size:var(--fs-sm);margin-top:10px' }, `Showing 12 of ${best.length}. Click a row to open it in the time model.`));
  }
  page.append(tm);

  page.append(h('section', { class: 'panel caveats' }, h('div', { class: 'panel-head' }, h('h3', null, 'How far these results go')),
    h('ul', null, caveats().map((c) => h('li', null, c)))));
  return page;
}

function caveats() {
  const D = S.D;
  const src = (D.meta.sources || [])[0] || {};
  const nSeed = D.concepts.filter((c) => c.status !== 'llm').length;
  const nSeedNames = D.terms.filter((t) => t.provenance !== 'llm').length;
  const nZhNames = D.terms.filter((t) => t.provenance !== 'llm' && t.lang && t.lang !== 'en').length;
  const out = [`The expert seed list (${fmtInt(nSeed)} concepts, ${fmtInt(nSeedNames)} names${nZhNames ? `, ${fmtInt(nZhNames)} of them Chinese` : ''}) and its event years were written by the team from domain knowledge; not every entry has been checked yet.${nZhNames ? '' : ' It is English-only.'}`];
  if (D.terms.some((t) => t.provenance === 'llm')) out.push('The LLM-added renamings are a separate list. An LLM proposed and checked them, and the team has not reviewed them yet.');
  if (src.id === 'abstracts') {
    out.push('Counts come from 38 metals journals at Elsevier and Springer Nature chosen by the team. 18,260 of the 61,900 papers are on metal additive manufacturing, so AM names have far more papers than other concepts.');
  } else if (src.id === 'zh') {
    out.push('The Chinese corpus samples six years only (2005, 2007, 2010, 2015, 2020 and 2024), from Chinese metallurgy journals listed on NAPSTIC. A first year or switch year can only be one of these years, and a first year of 2005 means 2005 or earlier.');
    out.push('The time-sequence model reads English text only, so it is not run on this corpus.');
  } else if (src.id === 'fulltext') {
    out.push('Only the Elsevier part of the team corpus (18 journals) has full text. The Springer Nature papers are in the abstracts corpus only.');
    out.push('Full text also counts names in methods sections. Instrument and software names are counted more often than in abstracts: OIM is also the name of the EBSD software, which is why orientation imaging microscopy switches to EBSD so late here.');
    out.push('Before about 1995 the text is OCR of scanned pages. OCR breaks some words, so early counts are slightly low.');
  } else {
    out.push('All counts come from one English library, collected by one materials group. It leans toward texture, EBSD and additive manufacturing.');
  }
  const dpy = (D.meta.docs_per_year || {}).en || {};
  const apy = (D.meta.abstracts_per_year || {}).en || {};
  let n = 0, a = 0;
  for (const [y, c] of Object.entries(dpy)) if (+y < 1990) { n += c; a += apy[y] || 0; }
  if (src.id !== 'fulltext' && n && a / n < 0.5) out.push('Before 1990 most records are a title only, so early curves rest on titles.');
  out.push('The event test is descriptive. The events were picked knowing the history, so a baseline with random event years is still needed before H1 can be called supported.');
  const tok = (D.drift && D.drift.model && D.drift.model.tokens) || {};
  if (isNum(tok.p1) && tok.p1 < 2e6) out.push(`Time-model periods before 2000 are small (${d3.format('.2~s')(tok.p1)} tokens for 1950–1989), so most old names are too rare to rank there.`);
  return out;
}

function h1Mini(r) {
  const W = 320;
  const H = 118;
  const m = { t: 14, r: 8, b: 18, l: 8 };
  const sh = Object.entries(r.share_new || {}).map(([yy, v]) => [+yy, +v]).filter(([yy, v]) => Number.isFinite(yy) && Number.isFinite(v)).sort((a, b) => a[0] - b[0]);
  if (!sh.length) return h('div', { class: 'empty' }, 'No share curve');
  const ev = r.nearest_event && isNum(r.nearest_event.year) ? r.nearest_event.year : null;
  const yrs = sh.map((d) => d[0]).concat(ev != null ? [ev] : []);
  const x0 = d3.min(yrs);
  const x1 = Math.max(d3.max(yrs), x0 + 4);
  const x = d3.scaleLinear().domain([x0, x1]).range([m.l, W - m.r]);
  const y = d3.scaleLinear().domain([0, 1]).range([H - m.b, m.t]);
  const byYear = new Map(sh);
  const pts = d3.range(x0, x1 + 1).map((yy) => ({ yy, v: byYear.has(yy) ? byYear.get(yy) : null }));
  const svg = d3.create('svg').attr('class', 'mini').attr('viewBox', `0 0 ${W} ${H}`).attr('role', 'img')
    .attr('aria-label', `Share of ${termName(r.to)} rising from ${x0} to ${x1}`);
  svg.append('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(0)).attr('y2', y(0)).attr('class', 'base');
  svg.append('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(0.5)).attr('y2', y(0.5)).attr('class', 'half');
  svg.append('text').attr('x', m.l + 2).attr('y', y(0.5) - 3).attr('class', 'mini-lab').text('50%');
  if (ev != null) {
    svg.append('line').attr('x1', x(ev)).attr('x2', x(ev)).attr('y1', m.t - 4).attr('y2', y(0)).attr('class', 'ev-line');
    const right = x(ev) > W - 60;
    svg.append('text').attr('x', x(ev) + (right ? -4 : 4)).attr('y', m.t + 4).attr('text-anchor', right ? 'end' : 'start').attr('class', 'mini-ev').text(ev);
  }
  const area = d3.area().defined((d) => d.v != null).x((d) => x(d.yy)).y0(y(0)).y1((d) => y(d.v)).curve(d3.curveMonotoneX);
  svg.append('path').attr('d', area(pts)).attr('class', 'mini-area');
  svg.append('path').attr('d', area.lineY1()(pts)).attr('class', 'mini-line');
  if (isNum(r.change_year)) svg.append('path').attr('d', d3.symbol(d3.symbolTriangle, 46)()).attr('transform', `translate(${x(r.change_year)},${y(0) + 7})`).attr('class', 'mini-cp');
  if (isNum(r.crossover_year)) svg.append('path').attr('d', d3.symbol(d3.symbolDiamond, 70)()).attr('transform', `translate(${x(r.crossover_year)},${y(0.5)})`).attr('class', 'mini-cross');
  svg.append('text').attr('x', m.l).attr('y', H - 2).attr('class', 'mini-lab').text(x0);
  svg.append('text').attr('x', W - m.r).attr('y', H - 2).attr('text-anchor', 'end').attr('class', 'mini-lab').text(x1);
  return svg.node();
}

function drawGapStrip(box, tied) {
  if (!tied.length) { box.append(h('div', { class: 'empty' }, 'No renaming in the data has a related event yet.')); return; }
  const W = Math.max(300, box.clientWidth);
  const narrow = W < 560;
  const g0 = Math.min(-5, d3.min(tied, (r) => r.gap_years) - 1);
  const g1 = Math.max(10, d3.max(tied, (r) => r.gap_years) + 1);
  const counts = new Map();
  for (const r of tied) counts.set(r.gap_years, (counts.get(r.gap_years) || 0) + 1);
  const stackMax = d3.max([...counts.values()]) || 1;
  const m = { t: 26, r: 14, b: 40, l: 14 };
  const R = narrow ? 6 : 7.5;
  const H = m.t + stackMax * (2 * R + 3) + 12 + m.b;
  const x = d3.scaleLinear().domain([g0, g1]).range([m.l, W - m.r]);
  const svg = d3.select(box).append('svg').attr('class', 'chart').attr('viewBox', `0 0 ${W} ${H}`).attr('width', W).attr('height', H).attr('role', 'img')
    .attr('aria-label', `Gap in years between event and change point for ${tied.length} renamings`);
  const base = H - m.b;
  svg.append('rect').attr('x', x(-3)).attr('width', x(3) - x(-3)).attr('y', m.t - 8).attr('height', base - m.t + 8).attr('class', 'gap-band');
  svg.append('text').attr('x', (x(-3) + x(3)) / 2).attr('y', m.t - 12).attr('text-anchor', 'middle').attr('class', 'gap-band-lab').text('within 3 years');
  svg.append('line').attr('x1', x(0)).attr('x2', x(0)).attr('y1', m.t - 8).attr('y2', base).attr('class', 'ev-line');
  svg.append('g').attr('class', 'axis').attr('transform', `translate(0,${base})`).call(d3.axisBottom(x).ticks(narrow ? 6 : 12).tickFormat((d) => (d > 0 ? `+${d}` : d === 0 ? 'event' : d)).tickSizeOuter(0));
  svg.append('text').attr('x', W - m.r).attr('y', H - 6).attr('text-anchor', 'end').attr('class', 'mini-lab').text('years from event to change point');
  const seen = new Map();
  const sorted = tied.slice().sort((a, b) => a.gap_years - b.gap_years || (a.change_year || 0) - (b.change_year || 0));
  for (const r of sorted) {
    const k = seen.get(r.gap_years) || 0;
    seen.set(r.gap_years, k + 1);
    const cy = base - 8 - R - k * (2 * R + 3);
    const inside = Math.abs(r.gap_years) <= 3;
    svg.append('circle').attr('cx', x(r.gap_years)).attr('cy', cy).attr('r', R).attr('class', inside ? 'gap-dot in' : 'gap-dot out')
      .style('cursor', 'pointer')
      .on('click', () => { location.hash = conceptHref(r.concept_id).slice(1); })
      .on('pointerenter', (ev) => tip.show(`<div class="tt-title">${esc(termName(r.from))} → ${esc(termName(r.to))}</div><div class="tt-row"><span>event</span><span>${esc(r.nearest_event.year)} ${esc(r.nearest_event.label)}</span></div><div class="tt-row"><span>change point</span><span>${esc(r.change_year)}</span></div><div class="tt-row"><span>gap</span><span>${r.gap_years > 0 ? '+' : ''}${r.gap_years} yr</span></div>`, ev))
      .on('pointermove', (ev) => tip.move(ev)).on('pointerleave', () => tip.hide());
  }
}

/* ---------- view: graph ---------- */
function viewGraph() {
  const D = S.D;
  const page = h('div', { class: 'wrap page' });
  page.append(h('div', { class: 'section-title' }, h('h2', null, 'Term graph'),
    h('p', null, 'Every name sits at the year it first appears in the corpus, in the lane of its concept. Solid arrows are renamings (older → newer); dashed arrows connect a Chinese name to its English counterpart. Scroll or pinch to zoom the time axis, drag to pan.')));
  if (!D.terms.length) { page.append(h('div', { class: 'empty' }, h('strong', null, 'No terms yet.'), 'terms.json is empty or missing.')); return page; }
  const types = [...new Set(D.edges.filter((e) => D.termById.has(e.source) && D.termById.has(e.target)).map((e) => e.type))];
  const langs = [...new Set(D.terms.map((t) => t.lang))].sort((a, b) => (a === 'en' ? -1 : b === 'en' ? 1 : a.localeCompare(b)));
  const frame = h('div', { class: 'graph-frame' });
  let api = null;
  const typeChips = h('div', { class: 'chips' }, types.map((tp) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(!S.graph.hiddenTypes.has(tp)),
    onclick: (ev) => { if (S.graph.hiddenTypes.has(tp)) S.graph.hiddenTypes.delete(tp); else S.graph.hiddenTypes.add(tp); ev.currentTarget.setAttribute('aria-pressed', String(!S.graph.hiddenTypes.has(tp))); api && api.filter(); } },
  edgeSwatch(tp), EDGE_LABEL[tp] || tp)));
  const langChips = h('div', { class: 'chips' }, langs.map((l) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(!S.graph.hiddenLangs.has(l)),
    onclick: (ev) => { if (S.graph.hiddenLangs.has(l)) S.graph.hiddenLangs.delete(l); else S.graph.hiddenLangs.add(l); ev.currentTarget.setAttribute('aria-pressed', String(!S.graph.hiddenLangs.has(l))); api && api.filter(); } },
  h('span', { class: 'dot', style: `background:${langColor(l)}` }), langName(l))));
  const reset = h('button', { type: 'button', class: 'chip', onclick: () => api && api.reset() }, 'Reset zoom');
  page.append(h('div', { class: 'filters' },
    types.length ? h('div', { class: 'filter-group' }, h('span', { class: 'eyebrow' }, 'Links'), typeChips) : null,
    h('div', { class: 'filter-group' }, h('span', { class: 'eyebrow' }, 'Languages'), langChips),
    h('div', { class: 'filter-group', style: 'margin-left:auto;align-self:flex-end' }, reset)));
  page.append(frame);
  page.append(h('div', { class: 'legend-graph' },
    h('span', null, 'Node size = documents'),
    D.terms.some((t) => !isNum(t.first_year)) ? h('span', null, svgInline('<circle cx="8" cy="8" r="5" fill="none" stroke="currentColor" stroke-dasharray="2 2"/>'), ' no corpus years yet (shown at right)') : null,
    h('span', null, 'Click a node or lane label to open its concept')));
  const cEdges = D.edges.filter((e) => D.conceptById.has(e.source) && D.conceptById.has(e.target));
  if (cEdges.length) page.append(h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', null, 'Links between concepts')), h('div', { class: 'relations' }, cEdges.map((e) => relationRow(e, null)))));
  const draw = () => { frame.innerHTML = ''; api = drawGraph(frame); };
  requestAnimationFrame(draw);
  onResize(draw);
  return page;
}
function svgInline(inner) {
  const s = h('span', { html: `<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">${inner}</svg>`, style: 'display:inline-flex;vertical-align:middle' });
  return s;
}
function edgeSwatch(tp) {
  const dash = { translation_of: '5 4', same_as: '1.5 3.5' }[tp] || '';
  const col = { renamed_to: 'var(--accent)', translation_of: 'var(--lang-zh)', same_as: 'var(--muted)' }[tp] || 'var(--faint)';
  return svgInline(`<line x1="1" y1="8" x2="15" y2="8" style="stroke:${col}" stroke-width="2" stroke-dasharray="${dash}" stroke-linecap="round"/>`);
}

function drawGraph(frame) {
  const D = S.D;
  const W = Math.max(320, frame.clientWidth);
  const narrow = W < 640;
  const concepts = D.concepts.filter((c) => (D.termsByConcept.get(c.id) || []).length)
    .sort((a, b) => (a.first_year ?? 9999) - (b.first_year ?? 9999));
  const labelW = narrow ? 104 : 190;
  const terms = D.terms.filter((t) => concepts.some((c) => c.id === t.concept_id));
  const hasUndated = terms.some((t) => !isNum(t.first_year));
  const undW = hasUndated ? (narrow ? 64 : 92) : 0;
  const top = 30;
  const baseH = narrow ? 64 : 76;
  const laneHs = concepts.map((c) => Math.min(180, Math.max(baseH, 30 + (D.termsByConcept.get(c.id) || []).length * (narrow ? 17 : 15))));
  const laneTops = [];
  let acc = top;
  for (const lh of laneHs) { laneTops.push(acc); acc += lh; }
  const H = acc + 8;
  const years = terms.filter((t) => isNum(t.first_year)).map((t) => t.first_year);
  const ext = years.length ? d3.extent(years) : D.yearExtent;
  const x = d3.scaleLinear().domain([ext[0] - 3, Math.max(ext[1] + 3, ext[0] + 5)]).range([labelW + 14, W - undW - 18]);
  const laneIdx = new Map(concepts.map((c, i) => [c.id, i]));
  const laneY = (cid) => { const i = laneIdx.get(cid); return laneTops[i] + laneHs[i] / 2; };
  const laneHOf = (cid) => laneHs[laneIdx.get(cid)];
  const maxDocs = d3.max(terms, (t) => t.n_docs || 0) || 1;
  const r = d3.scaleSqrt().domain([0, maxDocs]).range([4, narrow ? 11 : 15]);
  const undX = W - undW / 2;

  const nodes = terms.map((t) => ({ t, id: t.id, r: r(t.n_docs || 0), dated: isNum(t.first_year), tx: isNum(t.first_year) ? x(t.first_year) : undX, ty: laneY(t.concept_id) }));
  const sim = d3.forceSimulation(nodes)
    .force('x', d3.forceX((d) => d.tx).strength(1))
    .force('y', d3.forceY((d) => d.ty).strength(0.18))
    .force('c', d3.forceCollide((d) => d.r + (narrow ? 6 : 10)))
    .stop();
  for (let i = 0; i < 220; i++) sim.tick();
  for (const n of nodes) {
    const lh = laneHOf(n.t.concept_id);
    const lt = n.ty - lh / 2 + n.r + 4;
    const lb = n.ty + lh / 2 - n.r - 4;
    n.yy = Math.max(lt, Math.min(lb, n.y));
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const links = D.edges.filter((e) => byId.has(e.source) && byId.has(e.target)).map((e) => ({ e, s: byId.get(e.source), t: byId.get(e.target) }));

  const svg = d3.select(frame).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('width', W).attr('height', H)
    .attr('role', 'img').attr('aria-label', 'Time-ordered graph of names by concept');
  const defs = svg.append('defs');
  const clipId = `clip-${Math.random().toString(36).slice(2, 8)}`;
  defs.append('clipPath').attr('id', clipId).append('rect').attr('x', labelW).attr('y', 0).attr('width', W - labelW - undW).attr('height', H);
  const markers = { renamed_to: 'var(--accent)', translation_of: 'var(--lang-zh)', broader: 'var(--faint)', depends_on: 'var(--faint)' };
  const mid = {};
  for (const [tp, col] of Object.entries(markers)) {
    mid[tp] = `${clipId}-m-${tp}`;
    defs.append('marker').attr('id', mid[tp]).attr('viewBox', '0 0 10 10').attr('refX', 9).attr('refY', 5)
      .attr('markerWidth', 7).attr('markerHeight', 7).attr('markerUnits', 'userSpaceOnUse').attr('orient', 'auto-start-reverse')
      .append('path').attr('d', 'M0,0 L10,5 L0,10 z').style('fill', col);
  }
  // lanes
  const gLanes = svg.append('g');
  concepts.forEach((c, i) => {
    if (i % 2 === 0) gLanes.append('rect').attr('class', 'lane-bg').attr('x', 0).attr('y', laneTops[i]).attr('width', W).attr('height', laneHs[i]).style('opacity', 0.55);
    const lx = 10;
    const ly = laneTops[i] + laneHs[i] / 2;
    const g = gLanes.append('g').style('cursor', 'pointer').on('click', () => { location.hash = conceptHref(c.id).slice(1); });
    const label = c.label || c.id;
    const maxChars = narrow ? 13 : 24;
    g.append('text').attr('class', 'lane-label').attr('x', lx).attr('y', ly - 2).text(label.length > maxChars ? `${label.slice(0, maxChars - 1)}…` : label).append('title').text(label);
    g.append('text').attr('class', 'lane-code').attr('x', lx).attr('y', ly + 12).text(c.taxonomy && c.taxonomy.primary ? c.taxonomy.primary : '');
  });
  if (hasUndated) {
    svg.append('rect').attr('class', 'undated-band').attr('x', W - undW).attr('y', top).attr('width', undW).attr('height', H - top);
    svg.append('text').attr('x', undX).attr('y', top - 10).attr('text-anchor', 'middle').style('fill', 'var(--muted)').style('font-family', 'var(--font-mono)').style('font-size', '10px').text('undated');
  }
  const gAxis = svg.append('g').attr('class', 'axis').attr('transform', `translate(0,${top})`);
  const gGrid = svg.append('g').attr('clip-path', `url(#${clipId})`);
  const gEdges = svg.append('g').attr('clip-path', `url(#${clipId})`);
  const gEdgesUnd = svg.append('g');
  const gNodes = svg.append('g');

  const styleAxis = (g) => {
    g.selectAll('text').style('fill', 'var(--muted)').style('font-family', 'var(--font-mono)').style('font-size', '10.5px');
    g.selectAll('path,line').style('stroke', 'var(--line-strong)');
  };
  const nx = (n, xs) => (n.dated ? xs(n.t.first_year) : undX);
  const pathFor = (l, xs) => {
    const sx = nx(l.s, xs);
    const sy = l.s.yy;
    const tx = nx(l.t, xs);
    const ty = l.t.yy;
    let c1x; let c1y; let c2x; let c2y;
    if (laneIdx.get(l.s.t.concept_id) === laneIdx.get(l.t.t.concept_id)) {
      const lift = Math.min(laneHOf(l.s.t.concept_id) * 0.42, 14 + Math.abs(tx - sx) * 0.18);
      const yTop = Math.min(sy, ty) - lift;
      c1x = sx + (tx - sx) * 0.25; c1y = yTop; c2x = sx + (tx - sx) * 0.75; c2y = yTop;
    } else {
      c1x = (sx + tx) / 2; c1y = sy; c2x = (sx + tx) / 2; c2y = ty;
    }
    const shorten = (px, py, qx, qy, d) => { const L = Math.hypot(qx - px, qy - py) || 1; return [qx - ((qx - px) / L) * d, qy - ((qy - py) / L) * d]; };
    const directed = !UNDIRECTED.has(l.e.type);
    const [ex, ey] = shorten(c2x, c2y, tx, ty, l.t.r + (directed ? 3 : 1));
    const [bx, by] = shorten(c1x, c1y, sx, sy, l.s.r + 1);
    return `M${bx},${by} C${c1x},${c1y} ${c2x},${c2y} ${ex},${ey}`;
  };
  const edgeSel = links.map((l) => {
    const layer = l.s.dated && l.t.dated ? gEdges : gEdgesUnd;
    const p = layer.append('path').attr('class', `gedge type-${l.e.type}`);
    if (mid[l.e.type]) p.attr('marker-end', `url(#${mid[l.e.type]})`);
    p.append('title').text(`${nodeLabel(l.e.source)} ${EDGE_LABEL[l.e.type] || l.e.type} ${nodeLabel(l.e.target)}${l.e.year ? ` (${l.e.year})` : ''}`);
    return { l, p };
  });
  const nodeSel = gNodes.selectAll('g.gnode').data(nodes, (d) => d.id).join('g')
    .attr('class', (d) => `gnode${d.dated ? '' : ' undated'}`)
    .attr('tabindex', 0).attr('role', 'link').attr('aria-label', (d) => `${d.t.surface}, ${langName(d.t.lang)}${d.dated ? `, first ${d.t.first_year}` : ''}`);
  nodeSel.append('circle').attr('r', (d) => d.r).style('fill', (d) => langColor(d.t.lang)).style('stroke', (d) => (d.dated ? null : langColor(d.t.lang)));
  nodeSel.append('text')
    .attr('lang', (d) => langAttr(d.t.lang))
    .text((d) => {
      const s = d.t.surface || d.id;
      const ab = d.t.abbrevs && d.t.abbrevs[0];
      const lim = narrow ? 14 : 24;
      if (s.length > lim && ab) return ab;
      return s.length > lim + 4 ? `${s.slice(0, lim)}…` : s;
    });
  nodeSel.select('text').each(function (d) { d.tw = textWidth(this, this.textContent, 11.5); });
  const neighbors = new Map(nodes.map((n) => [n.id, new Set([n.id])]));
  for (const { l } of edgeSel) { neighbors.get(l.s.id).add(l.t.id); neighbors.get(l.t.id).add(l.s.id); }
  nodeSel
    .on('pointerenter', (ev, d) => {
      const nb = neighbors.get(d.id);
      nodeSel.classed('dim', (o) => !nb.has(o.id));
      for (const { l, p } of edgeSel) p.classed('dim', !(l.s.id === d.id || l.t.id === d.id));
      const c = D.conceptById.get(d.t.concept_id);
      tip.show(`<div class="tt-title" ${d.t.lang !== 'en' ? `lang="${esc(d.t.lang)}"` : ''}>${esc(d.t.surface)}${d.t.abbrevs && d.t.abbrevs.length ? ` <span class="muted">(${esc(d.t.abbrevs.join(', '))})</span>` : ''}</div>
        ${d.t.romanization ? `<div class="muted">${esc(d.t.romanization)}${d.t.gloss_en ? ` · “${esc(d.t.gloss_en)}”` : ''}</div>` : ''}
        <div class="tt-row"><span>${esc(langName(d.t.lang))} · ${esc(c ? c.label : '')}</span><span></span></div>
        <div class="tt-row"><span>years</span><span>${d.dated ? `${d.t.first_year}–${d.t.last_year ?? ''}` : 'not counted yet'}</span></div>
        <div class="tt-row"><span>documents</span><span>${fmtInt(d.t.n_docs ?? 0)}</span></div>
        ${d.t.origin ? `<div class="tt-row"><span>origin</span><span>${esc(ORIGIN_LABEL[d.t.origin] || d.t.origin)}</span></div>` : ''}`, ev);
    })
    .on('pointermove', (ev) => tip.move(ev))
    .on('pointerleave', () => { nodeSel.classed('dim', false); for (const { p } of edgeSel) p.classed('dim', false); tip.hide(); })
    .on('click', (ev, d) => { tip.hide(); location.hash = conceptHref(d.t.concept_id).slice(1); })
    .on('keydown', (ev, d) => { if (ev.key === 'Enter') location.hash = conceptHref(d.t.concept_id).slice(1); });

  let xs = x;
  const place = (xsNew, animate) => {
    xs = xsNew;
    gAxis.call(d3.axisTop(xs).ticks(Math.max(3, Math.floor((W - labelW - undW) / 90))).tickFormat(d3.format('d')).tickSizeOuter(0)).call(styleAxis);
    gAxis.selectAll('.tick').style('display', (d) => (xs(d) < labelW + 6 || xs(d) > W - undW - 6 ? 'none' : null));
    gGrid.selectAll('line').data(xs.ticks(Math.max(3, Math.floor((W - labelW - undW) / 90)))).join('line')
      .attr('x1', (d) => xs(d)).attr('x2', (d) => xs(d)).attr('y1', top).attr('y2', H).style('stroke', 'var(--line)').style('stroke-dasharray', '2 4');
    const tn = animate && !REDUCED ? nodeSel.transition().duration(700).ease(d3.easeCubicOut) : nodeSel;
    tn.attr('transform', (d) => `translate(${nx(d, xs)},${d.yy})`);
    nodeSel.style('display', (d) => (S.graph.hiddenLangs.has(d.t.lang) ? 'none' : null))
      .style('visibility', (d) => (d.dated && (nx(d, xs) < labelW - 2 || nx(d, xs) > W - undW + 2) ? 'hidden' : null));
    for (const { l, p } of edgeSel) {
      const d = pathFor(l, xs);
      if (animate && !REDUCED) p.transition().duration(700).ease(d3.easeCubicOut).attr('d', d); else p.attr('d', d);
    }
    // labels: try right, left, above, below; hide a label only when every side collides
    const vis = nodes.filter((n) => !S.graph.hiddenLangs.has(n.t.lang) && !(n.dated && (nx(n, xs) < labelW - 2 || nx(n, xs) > W - undW + 2)));
    const items = vis.map((n) => ({ x: nx(n, xs), y: n.yy, r: n.r, w: n.tw, h: 14, pri: n.t.n_docs || 0, sides: n.dated ? null : ['left', 'below', 'above'] }));
    const pos = placeLabels(items, [labelW + 2, top + 2, W - 2, H - 2]);
    const posById = new Map(vis.map((n, i) => [n.id, pos[i]]));
    nodeSel.select('text').each(function (n) {
      const p = posById.get(n.id);
      const el = d3.select(this);
      if (!p || !p.show) { el.style('display', 'none'); return; }
      el.style('display', null).attr('x', p.x - nx(n, xs)).attr('y', p.y - n.yy + 10.5);
    });
  };
  const filter = () => {
    for (const { l, p } of edgeSel) {
      const hidden = S.graph.hiddenTypes.has(l.e.type) || S.graph.hiddenLangs.has(l.s.t.lang) || S.graph.hiddenLangs.has(l.t.t.lang);
      p.style('display', hidden ? 'none' : null);
    }
    nodeSel.style('display', (d) => (S.graph.hiddenLangs.has(d.t.lang) ? 'none' : null));
  };
  // initial entrance: grow from the left edge
  if (!REDUCED) {
    nodeSel.attr('transform', (d) => `translate(${labelW + 14},${d.yy})`).style('opacity', 0)
      .transition().delay((d, i) => 60 + i * 18).duration(650).style('opacity', 1);
  }
  place(x, !REDUCED);
  filter();
  const zoom = d3.zoom().scaleExtent([1, 12])
    .extent([[labelW, 0], [W - undW, H]])
    .translateExtent([[labelW, 0], [W - undW, H]])
    .on('zoom', (ev) => place(ev.transform.rescaleX(x), false));
  svg.call(zoom).on('dblclick.zoom', null);
  frame.append(h('span', { class: 'zoom-hint' }, 'scroll to zoom · drag to pan'));
  return { filter, reset: () => svg.transition().duration(REDUCED ? 0 : 500).call(zoom.transform, d3.zoomIdentity) };
}

/* ---------- view: drift (time-sequence model) ---------- */
function viewDrift() {
  const D = S.D;
  const page = h('div', { class: 'wrap page' });
  const intro = h('div', { class: 'section-title' }, h('h2', null, 'Time-sequence model'),
    h('p', null, 'A word-embedding model is trained separately on each period of the corpus, and the periods are rotated into one shared space. A term\'s neighbours show what it was used alongside in each period; a low similarity between periods means its usage changed.'));
  page.append(intro);
  if (!D.drift) {
    if (((S.D.meta.sources || [])[0] || {}).id === 'zh') {
      page.append(h('div', { class: 'empty' }, h('strong', null, 'Not run on this corpus.'), 'The time-sequence model reads English text only. Pick an English corpus in the corpus menu to see it.'));
      return page;
    }
    page.append(h('div', { class: 'empty' }, h('strong', null, 'The time-sequence model has not been exported yet.'), 'drift.json is empty or missing. Once the per-period embeddings are trained, this page shows each term\'s neighbours by period, its path through the shared space, and temporal analogies.'));
    return page;
  }
  const dterms = D.drift.terms;
  const periods = (D.drift.model && D.drift.model.periods && D.drift.model.periods.length) ? D.drift.model.periods : (D.meta.periods || []).map((p) => p.id);
  const pLabel = (id) => (D.periodById.get(id) && D.periodById.get(id).label) || id;
  const pIndex = (id) => Math.max(0, periods.indexOf(id));
  const tokens = Object.keys(dterms);
  if (!S.drift.term || !dterms[S.drift.term]) {
    const fromAnalogy = (D.drift.analogies || []).map((a) => a.query).find((q) => dterms[q]);
    const counts = tokens.map((t) => [t, Object.keys(dterms[t].by_period || {}).length]).sort((a, b) => b[1] - a[1]);
    S.drift.term = (dterms.selective_laser_melting && 'selective_laser_melting') || fromAnalogy || (counts[0] && counts[0][0]);
  }
  // picker
  const groups = new Map();
  for (const tk of tokens) {
    const cid = dterms[tk].concept_id || (D.tokenToTerm.get(tk) && D.tokenToTerm.get(tk).concept_id) || '';
    if (!groups.has(cid)) groups.set(cid, []);
    groups.get(cid).push(tk);
  }
  const sel = h('select', { class: 'select', id: 'drift-term', 'aria-label': 'Term', onchange: (ev) => {
    S.drift.term = ev.target.value;
    if ((D.drift.analogies || []).some((a) => a.query === S.drift.term)) { S.drift.query = S.drift.term; S.drift.period = null; }
    paint();
  } },
    [...groups.entries()].map(([cid, tks]) => h('optgroup', { label: (D.conceptById.get(cid) && D.conceptById.get(cid).label) || 'Other' },
      tks.map((tk) => h('option', { value: tk, selected: tk === S.drift.term ? true : null }, dterms[tk].label || tokText(tk))))));
  page.append(h('div', { class: 'drift-head' }, h('label', { for: 'drift-term', class: 'controls' }, h('span', { class: 'eyebrow' }, 'Term'), sel),
    h('div', { class: 'legend' }, periods.map((p, i) => h('span', null, h('i', { style: `background:${periodColor(i)}` }), pLabel(p))),
      h('span', { class: 'muted', title: 'As steel is heated its oxide film turns straw, bronze, purple, then blue.' }, '· periods in temper colours'))));

  const colsPanel = h('section', { class: 'panel' });
  const trajPanel = h('div', { class: 'traj-wrap' });
  const analogyPanel = h('section', { class: 'panel analogy' });
  page.append(colsPanel, trajPanel, analogyPanel);
  const m = D.drift.model || {};
  page.append(h('div', { class: 'model-note' },
    m.method ? h('span', null, m.method) : null,
    m.dim ? h('span', null, `${m.dim} dimensions`) : null,
    periods.map((p) => (m.tokens && m.tokens[p] != null ? h('span', null, `${pLabel(p)}: ${d3.format('.2s')(m.tokens[p])} tokens${m.vocab && m.vocab[p] ? `, ${d3.format(',')(m.vocab[p])} words` : ''}`) : null))));

  const switchTo = (tk) => { S.drift.term = tk; sel.value = tk; paint(); colsPanel.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' }); };
  const wordEl = (w) => {
    if (dterms[w] && w !== S.drift.term) return h('button', { type: 'button', onclick: () => switchTo(w), title: 'Show this term' }, tokText(w));
    const t = D.tokenToTerm.get(w);
    if (t && w !== S.drift.term) return h('a', { href: conceptHref(t.concept_id), style: 'font-weight:600;text-decoration:none' }, tokText(w));
    return h('span', null, tokText(w));
  };

  const paint = () => {
    const tk = S.drift.term;
    const dt = dterms[tk];
    const bp = dt.by_period || {};
    // neighbour columns
    colsPanel.innerHTML = '';
    colsPanel.append(h('div', { class: 'panel-head' }, h('div', { class: 'section-title' }, h('h3', null, `Neighbours of “${dt.label || tokText(tk)}”`),
      h('p', null, 'Nearest words in each period, by cosine similarity. Bold words are other terms in the atlas; click one to follow it.'))),
    dt.concept_id ? h('a', { href: conceptHref(dt.concept_id), class: 'backlink' }, 'Open concept →') : null);
    const cols = h('div', { class: 'period-cols' });
    const live = periods.filter((p) => bp[p] && (bp[p].neighbors || []).length);
    const rare = periods.filter((p) => !live.includes(p));
    periods.forEach((p, i) => {
      const d = bp[p];
      if (!live.includes(p)) return;
      const col = h('div', { class: 'pcol' }, h('div', { class: 'pcol-head' },
        h('span', { class: 'plabel' }, h('i', { style: `background:${periodColor(i)}` }), pLabel(p)),
        h('span', { class: 'pfreq' }, d && d.freq != null ? `${fmtInt(d.freq)} occurrences` : '')));
      {
        col.append(h('ol', { class: 'nlist' }, d.neighbors.slice(0, 10).map(([w, s]) => h('li', null,
          h('span', { class: 'nw', style: `--w:${Math.max(4, Math.min(100, (s || 0) * 100))}%;--bar:${periodColor(i)}` }, wordEl(w)),
          h('span', { class: 'ns' }, isNum(s) ? s.toFixed(2) : '')))));
      }
      cols.append(col);
    });
    colsPanel.append(cols);
    if (rare.length) colsPanel.append(h('p', { class: 'missing-line' }, `Too rare to model in ${rare.map(pLabel).join(', ')}. A period needs at least 3–5 occurrences of the term.`));

    // trajectory + stability
    trajPanel.innerHTML = '';
    const tBox = h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('div', { class: 'section-title' }, h('h3', null, 'Path through the shared space'),
      h('p', null, 'The term\'s position in each period after alignment (2-D projection), with a few of its neighbours.'))));
    const sBox = h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('div', { class: 'section-title' }, h('h3', null, 'Stability between periods'),
      h('p', null, 'Cosine similarity of the term with itself across consecutive periods. 1 means unchanged usage.'))));
    trajPanel.append(tBox, sBox);
    requestAnimationFrame(() => { drawTrajectory(tBox, bp, periods, pLabel, pIndex); drawStability(sBox, dt.stability || [], pLabel, pIndex); });

    paintAnalogy();
  };

  const paintAnalogy = () => {
    analogyPanel.innerHTML = '';
    const analogies = (D.drift.analogies || []).filter((a) => a && a.query && a.to_period && (a.results || []).length);
    analogyPanel.append(h('div', { class: 'section-title' }, h('h3', null, 'Temporal analogy'),
      h('p', null, 'Take a term\'s vector in one period, carry it into an earlier period\'s aligned space, and list the nearest words there. This is how the model suggests older names for today\'s terms.')));
    if (!analogies.length) { analogyPanel.append(h('div', { class: 'empty' }, 'No analogies exported yet.')); return; }
    const queries = [...new Set(analogies.map((a) => a.query))];
    const rankOf = (x) => (isNum(x.hit_rank) ? x.hit_rank : 1e9);
    if (!queries.includes(S.drift.query)) S.drift.query = analogies.slice().sort((x, y) => rankOf(x) - rankOf(y))[0].query;
    const forQ = analogies.filter((a) => a.query === S.drift.query);
    if (!forQ.some((a) => a.to_period === S.drift.period)) {
      S.drift.period = forQ.slice().sort((x, y) => rankOf(x) - rankOf(y) || pIndex(x.to_period) - pIndex(y.to_period))[0].to_period;
    }
    const a = forQ.find((x) => x.to_period === S.drift.period);
    const known = forQ.filter((x) => x.to_period === S.drift.period && x.expected);
    const knownSet = new Set(known.map((x) => x.expected));
    const qSel = h('select', { class: 'select', id: 'analogy-query', 'aria-label': 'Query term', onchange: (ev) => { S.drift.query = ev.target.value; S.drift.period = null; paintAnalogy(); } },
      queries.map((q) => h('option', { value: q, selected: q === S.drift.query ? true : null }, (dterms[q] && dterms[q].label) || tokText(q))));
    const pSel = h('select', { class: 'select', id: 'analogy-period', 'aria-label': 'Target period', onchange: (ev) => { S.drift.period = ev.target.value; paintAnalogy(); } },
      [...new Map(forQ.map((x1) => [x1.to_period, x1])).values()].sort((x1, x2) => pIndex(x1.to_period) - pIndex(x2.to_period)).map((x1) => h('option', { value: x1.to_period, selected: x1.to_period === S.drift.period ? true : null }, pLabel(x1.to_period))));
    analogyPanel.append(h('div', { class: 'analogy-q' }, 'What was', qSel, 'called in', pSel, '?'));
    const max = d3.max(a.results, (r) => r[1]) || 1;
    const bars = h('div', { class: 'bars' }, a.results.slice(0, 10).map(([w, s], i) => h('div', { class: `bar-row${i === 0 ? ' top' : ''}${knownSet.has(w) ? ' hit' : ''}` },
      h('span', { class: 'bl' }, wordEl(w)),
      h('span', { class: 'bt' }, h('span', { class: 'bf', 'data-w': `${(s / max) * 100}%`, style: `background:${periodColor(pIndex(a.to_period))}` })),
      h('span', { class: 'bv' }, isNum(s) ? s.toFixed(2) : ''))));
    const vocab = (D.drift.model && D.drift.model.vocab) || {};
    const checks = known.length ? h('div', { class: 'known' }, known.map((x) => {
      const dir = pIndex(x.to_period) < pIndex(x.from_period) ? 'older' : 'newer';
      const ok = isNum(x.hit_rank);
      return h('div', { class: `known-row${ok && x.hit_rank <= 10 ? ' good' : ''}` },
        h('span', { class: 'known-rank' }, ok ? `#${x.hit_rank}` : '–'),
        h('span', null, `Known ${dir} name in our seed list: `, h('b', null, tokText(x.expected)), '. ',
          ok ? `The model ranks it ${x.hit_rank} of ${fmtInt(vocab[x.to_period] || null)} words in ${pLabel(x.to_period)}.` : `It does not occur often enough in ${pLabel(x.to_period)} to be ranked.`));
    })) : null;
    analogyPanel.append(bars, checks, h('p', { class: 'muted', style: 'font-size:var(--fs-sm)' }, `Query vector from ${pLabel(a.from_period)}; neighbours searched in ${pLabel(a.to_period)}. The model is never told which names are linked; the seed list is used only to score it.`));
    requestAnimationFrame(() => requestAnimationFrame(() => bars.querySelectorAll('.bf').forEach((b) => { b.style.width = b.dataset.w; })));
  };
  paint();
  onResize(paint);
  if (S.drift.focusAnalogy) {
    S.drift.focusAnalogy = false;
    setTimeout(() => analogyPanel.scrollIntoView({ behavior: 'auto', block: 'start' }), 80);
  }
  return page;
}

function drawTrajectory(box, bp, periods, pLabel, pIndex) {
  const pts = periods.filter((p) => bp[p] && Array.isArray(bp[p].xy) && bp[p].xy.length === 2).map((p) => ({ p, x: +bp[p].xy[0], y: +bp[p].xy[1], i: pIndex(p) }));
  if (!pts.length) { box.append(h('div', { class: 'empty' }, 'No 2-D coordinates exported for this term.')); return; }
  const nbs = [];
  for (const p of periods) for (const n of (bp[p] && bp[p].neighbors_xy) || []) if (n && n.length >= 3) nbs.push({ w: n[0], x: +n[1], y: +n[2], i: pIndex(p) });
  const all = pts.concat(nbs);
  const W = Math.max(280, box.clientWidth - 40);
  const H = Math.min(380, Math.max(260, W * 0.62));
  const pad = 34;
  const xe = d3.extent(all, (d) => d.x);
  const ye = d3.extent(all, (d) => d.y);
  const span = Math.max(xe[1] - xe[0], ye[1] - ye[0], 0.2);
  const k = Math.min((W - 2 * pad) / Math.max(xe[1] - xe[0], span * 0.4), (H - 2 * pad) / Math.max(ye[1] - ye[0], span * 0.4));
  const cx = (xe[0] + xe[1]) / 2;
  const cy = (ye[0] + ye[1]) / 2;
  const X = (v) => W / 2 + (v - cx) * k;
  const Y = (v) => H / 2 - (v - cy) * k;
  const svg = d3.select(box).append('svg').attr('class', 'chart').attr('viewBox', `0 0 ${W} ${H}`).attr('width', W).attr('height', H).attr('role', 'img').attr('aria-label', 'Trajectory of the term across periods');
  const mId = `traj-${Math.random().toString(36).slice(2, 8)}`;
  svg.append('defs').append('marker').attr('id', mId).attr('viewBox', '0 0 10 10').attr('refX', 9).attr('refY', 5).attr('markerWidth', 8).attr('markerHeight', 8).attr('markerUnits', 'userSpaceOnUse').attr('orient', 'auto')
    .append('path').attr('d', 'M0,0 L10,5 L0,10 z').style('fill', 'var(--fg)');
  const gN = svg.append('g');
  const nTexts = nbs.map((n) => {
    gN.append('circle').attr('cx', X(n.x)).attr('cy', Y(n.y)).attr('r', 3).style('fill', periodColor(n.i)).style('opacity', 0.55);
    return gN.append('text').style('fill', 'var(--muted)').style('font-family', 'var(--font-body)').style('font-size', '10.5px').text(tokText(n.w));
  });
  for (let j = 0; j < pts.length - 1; j++) {
    const a = pts[j];
    const b = pts[j + 1];
    const L = Math.hypot(X(b.x) - X(a.x), Y(b.y) - Y(a.y)) || 1;
    const ux = (X(b.x) - X(a.x)) / L;
    const uy = (Y(b.y) - Y(a.y)) / L;
    const p = svg.append('path').attr('d', `M${X(a.x) + ux * 9},${Y(a.y) + uy * 9} L${X(b.x) - ux * 10},${Y(b.y) - uy * 10}`)
      .style('stroke', 'var(--fg)').style('stroke-width', 1.8).style('fill', 'none').attr('marker-end', `url(#${mId})`);
    if (!REDUCED) {
      const len = p.node().getTotalLength();
      p.attr('stroke-dasharray', `${len} ${len}`).attr('stroke-dashoffset', len).transition().delay(250 + j * 450).duration(500).attr('stroke-dashoffset', 0);
    }
  }
  const gP = svg.append('g');
  const pTexts = pts.map((d, j) => {
    const g = gP.append('g');
    g.append('circle').attr('cx', X(d.x)).attr('cy', Y(d.y)).attr('r', 7.5).style('fill', periodColor(d.i)).style('stroke', 'var(--surface)').style('stroke-width', 2);
    const t = g.append('text')
      .style('fill', 'var(--fg)').style('font-family', 'var(--font-mono)').style('font-size', '11px').style('font-weight', 500)
      .style('paint-order', 'stroke').style('stroke', 'var(--surface)').style('stroke-width', 3).text(pLabel(d.p));
    if (!REDUCED) g.style('opacity', 0).transition().delay(j * 450).duration(350).style('opacity', 1);
    return t;
  });
  const items = pts.map((d, j) => ({ x: X(d.x), y: Y(d.y), r: 7.5, w: textWidth(pTexts[j].node(), pLabel(d.p), 11), h: 14, pri: 1000 - j, keep: true }))
    .concat(nbs.map((n, j) => ({ x: X(n.x), y: Y(n.y), r: 3, w: textWidth(nTexts[j].node(), tokText(n.w), 10.5), h: 13, pri: 0 })));
  const pos = placeLabels(items, [2, 2, W - 2, H - 2]);
  pts.forEach((d, j) => pTexts[j].attr('x', pos[j].x).attr('y', pos[j].y + 10.5));
  nbs.forEach((n, j) => {
    const p = pos[pts.length + j];
    if (!p.show) nTexts[j].style('display', 'none');
    else nTexts[j].attr('x', p.x).attr('y', p.y + 10);
  });
}

function drawStability(box, stab, pLabel, pIndex) {
  const rows = stab.filter((s) => s && isNum(s.cos)).sort((a, b) => pIndex(a.from) - pIndex(b.from));
  if (!rows.length) { box.append(h('div', { class: 'empty' }, 'The term appears in fewer than two periods, so there is nothing to compare.')); return; }
  const W = Math.max(240, box.clientWidth - 40);
  const H = 220;
  const m = { t: 18, r: 18, b: 40, l: 36 };
  const short = (id) => String(pLabel(id)).split(/[–-]/)[0];
  const x = d3.scalePoint().domain(rows.map((r) => `${r.from}>${r.to}`)).range([m.l + 18, W - m.r - 18]);
  const y = d3.scaleLinear().domain([0, 1]).range([H - m.b, m.t]);
  const svg = d3.select(box).append('svg').attr('class', 'chart').attr('viewBox', `0 0 ${W} ${H}`).attr('width', W).attr('height', H).attr('role', 'img').attr('aria-label', 'Stability between consecutive periods');
  svg.append('g').attr('class', 'grid').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickSize(-(W - m.l - m.r)).tickFormat(''));
  svg.append('g').attr('class', 'axis').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickSizeOuter(0));
  svg.append('g').attr('class', 'axis').attr('transform', `translate(0,${H - m.b})`).call(d3.axisBottom(x).tickSizeOuter(0).tickFormat((k) => { const [a, b] = k.split('>'); return `${short(a)}→${short(b)}`; }));
  const line = d3.line().x((r) => x(`${r.from}>${r.to}`)).y((r) => y(r.cos));
  svg.append('path').attr('d', line(rows)).style('fill', 'none').style('stroke', 'var(--accent)').style('stroke-width', 2);
  for (const r of rows) {
    svg.append('circle').attr('cx', x(`${r.from}>${r.to}`)).attr('cy', y(r.cos)).attr('r', 4.5).style('fill', 'var(--accent)').style('stroke', 'var(--surface)').style('stroke-width', 2);
    svg.append('text').attr('x', x(`${r.from}>${r.to}`)).attr('y', y(r.cos) - 10).attr('text-anchor', 'middle').style('fill', 'var(--fg)').text(r.cos.toFixed(2));
  }
}

/* ---------- view: languages ---------- */
function viewLanguages() {
  const D = S.D;
  const page = h('div', { class: 'wrap page' });
  page.append(h('div', { class: 'section-title' }, h('h2', null, 'Across languages'),
    h('p', null, 'H2 asks whether Chinese literature adopts English-origin terms after a delay, and whether it borrows the sound or translates the meaning. First years are first appearances in our corpus, not historical origins.')));
  const zhLangs = [...new Set(D.terms.map((t) => t.lang).filter((l) => l && l !== 'en'))];
  const cur = S.corpora.find((c) => c.id === S.corpus) || {};
  const ref = cur.h2_reference ? S.corpora.find((c) => c.id === cur.h2_reference) : null;
  let enFirst = (cid) => firstYearByLang(cid, 'en');
  if (ref) {
    S.refTerms = S.refTerms || {};
    const refKey = `${S.base}/${ref.id}`;
    if (!(refKey in S.refTerms)) {
      S.refTerms[refKey] = null; // loading
      fetchJSON(`${refKey}/terms.json`).then((v) => {
        S.refTerms[refKey] = v || [];
        if (currentRoute().name === 'languages' && S.corpus === cur.id && `${S.base}/${ref.id}` === refKey) render();
      });
    }
    const byC = new Map();
    for (const t of S.refTerms[refKey] || []) {
      if (t.lang === 'en' && isNum(t.first_year)) byC.set(t.concept_id, Math.min(byC.get(t.concept_id) ?? Infinity, t.first_year));
    }
    enFirst = (cid) => (byC.has(cid) ? byC.get(cid) : null);
    page.append(h('p', { class: 'muted' }, `English first years: ${ref.label}. Chinese first years: ${cur.label}, which samples only 2005, 2007, 2010, 2015, 2020 and 2024, so a Chinese first year of 2005 means 2005 or earlier.`));
  } else if (S.corpora.some((c) => c.h2_reference)) {
    page.append(h('p', { class: 'muted' }, 'This is an English corpus; the few Chinese names below come from papers in it that contain Chinese text. Pick the Chinese corpus in the corpus menu to compare it with English.'));
  }
  // dumbbell
  const rows = [];
  for (const c of D.concepts) {
    const en = enFirst(c.id);
    for (const l of zhLangs) {
      const o = firstYearByLang(c.id, l);
      if (en != null && o != null) rows.push({ c, en, o, lang: l, lag: o - en });
    }
  }
  if (ref && rows.length) {
    // a Chinese first year equal to the first sampled year only says "this year or earlier": no lag can be read off
    const first = Math.min(...rows.map((r) => r.o));
    const censored = rows.filter((r) => r.o === first);
    rows.splice(0, rows.length, ...rows.filter((r) => r.o !== first));
    page.append(h('p', { class: 'muted' }, `${fmtInt(censored.length)} concepts already appear in the first Chinese sample (${first}), so their lag cannot be measured; they are left out of the chart. ${fmtInt(rows.length)} concepts first appear in a later Chinese sample.`));
  }
  const dumb = h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('div', { class: 'section-title' }, h('h3', null, 'Adoption lag'),
    h('p', null, 'First year a concept appears in English (left dot) and in Chinese (right dot). The number is the lag in years.'))));
  page.append(dumb);
  if (!rows.length) {
    dumb.append(h('div', { class: 'empty' }, h('strong', null, S.corpora.some((c) => c.h2_reference) ? 'Nothing to compare.' : 'Chinese counts are not in yet.'),
      ref && S.refTerms[`${S.base}/${ref.id}`] === null ? 'Loading the English corpus…'
        : S.corpora.some((c) => c.h2_reference) ? 'No concept has both an English and a Chinese first year here.'
        : zhLangs.length ? 'Chinese names are listed from the seed list, but the Chinese corpus has not been counted, so there are no first-appearance years to compare. This chart fills in once it is.' : 'No non-English names are in the data yet.'));
  } else {
    requestAnimationFrame(() => drawDumbbell(dumb, rows));
    onResize(() => { dumb.querySelectorAll('svg').forEach((s) => s.remove()); drawDumbbell(dumb, rows); });
  }

  // origins
  const zhTerms = D.terms.filter((t) => t.lang && t.lang !== 'en');
  const groupsOrder = ['transliteration', 'calque', 'native_craft', 'other'];
  const groups = new Map(groupsOrder.map((g) => [g, []]));
  for (const t of zhTerms) groups.get(groupsOrder.includes(t.origin) ? t.origin : 'other').push(t);
  const colors = { transliteration: 'var(--c3)', calque: 'var(--c4)', native_craft: 'var(--c2)', other: 'var(--c6)' };
  const oPanel = h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('div', { class: 'section-title' }, h('h3', null, 'How the Chinese names were formed'),
    h('p', null, `${zhTerms.length} non-English names, grouped by how they were coined.`))));
  if (!zhTerms.length) oPanel.append(h('div', { class: 'empty' }, 'No non-English names yet.'));
  else {
    oPanel.append(h('div', { class: 'origin-bar', role: 'img', 'aria-label': groupsOrder.map((g) => `${g}: ${groups.get(g).length}`).join(', ') },
      groupsOrder.filter((g) => groups.get(g).length).map((g) => h('span', { style: `flex-grow:${groups.get(g).length};background:${colors[g]}`, title: `${ORIGIN_LABEL[g] || g}: ${groups.get(g).length}` }))));
    oPanel.append(h('div', { class: 'origin-groups', style: 'margin-top:16px' }, groupsOrder.filter((g) => groups.get(g).length).map((g) => h('div', { class: 'origin-group' },
      h('h3', null, h('span', { class: 'dot', style: `background:${colors[g]};width:10px;height:10px` }), g === 'other' ? 'Other' : (ORIGIN_LABEL[g] || g), h('span', { class: 'muted mono', style: 'font-weight:400' }, groups.get(g).length)),
      h('p', null, ORIGIN_EXPLAIN[g]),
      h('div', { class: 'chips' }, groups.get(g).slice(0, 12).map((t) => h('a', { class: 'zh-chip', href: conceptHref(t.concept_id) },
        h('span', { class: 'zh', lang: t.lang }, t.surface),
        h('span', { class: 'sub' }, [t.romanization, t.gloss_en ? `“${t.gloss_en}”` : null].filter(Boolean).join(' · ') || (D.conceptById.get(t.concept_id) || {}).label || '')))),
      groups.get(g).length > 12 ? h('p', { class: 'muted', style: 'font-size:var(--fs-xs)' }, `+${groups.get(g).length - 12} more in the table below`) : null))));
  }
  page.append(oPanel);

  // bilingual table
  const tRows = D.concepts.map((c) => {
    const ts = D.termsByConcept.get(c.id) || [];
    const en = ts.filter((t) => t.lang === 'en');
    const ot = ts.filter((t) => t.lang !== 'en');
    const fe = firstYearByLang(c.id, 'en');
    const fo = ot.length ? d3.min(ot, (t) => t.first_year) : null;
    return h('tr', null,
      h('td', null, h('a', { href: conceptHref(c.id), style: 'font-weight:600' }, c.label)),
      h('td', null, en.map((t) => t.surface).join('; ') || '–'),
      h('td', null, ot.length ? h('div', { class: 'term-cell' }, ot.map((t) => h('span', null, h('span', { lang: t.lang, style: 'font-weight:500' }, t.surface), t.romanization ? h('span', { class: 'sub' }, ` ${t.romanization}`) : null))) : '–'),
      h('td', { class: 'num' }, fe ?? '–'), h('td', { class: 'num' }, fo ?? '–'), h('td', { class: 'num' }, fe != null && fo != null ? `${fo - fe >= 0 ? '+' : ''}${fo - fe}` : '–'));
  });
  page.append(h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', null, 'Names side by side')),
    h('div', { class: 'table-scroll' }, h('table', { class: 'data' }, h('thead', null, h('tr', null, h('th', null, 'Concept'), h('th', null, 'English'), h('th', null, 'Chinese'), h('th', { class: 'num' }, 'First en'), h('th', { class: 'num' }, 'First zh'), h('th', { class: 'num' }, 'Lag'))), h('tbody', null, tRows)))));
  return page;
}

function drawDumbbell(box, rows) {
  rows = rows.slice().sort((a, b) => a.en - b.en);
  const W = Math.max(300, box.clientWidth - 40);
  const narrow = W < 560;
  const m = { t: 26, r: 56, b: 28, l: narrow ? 108 : 210 };
  const rowH = 34;
  const H = m.t + rows.length * rowH + m.b;
  const ext = d3.extent(rows.flatMap((r) => [r.en, r.o]));
  const x = d3.scaleLinear().domain([ext[0] - 3, ext[1] + 3]).range([m.l, W - m.r]).nice();
  const svg = d3.select(box).append('svg').attr('class', 'chart').attr('viewBox', `0 0 ${W} ${H}`).attr('width', W).attr('height', H).attr('role', 'img').attr('aria-label', 'First appearance by language');
  svg.append('g').attr('class', 'grid').attr('transform', `translate(0,${H - m.b})`).call(d3.axisBottom(x).ticks(6).tickSize(-(H - m.t - m.b)).tickFormat(''));
  svg.append('g').attr('class', 'axis').attr('transform', `translate(0,${H - m.b})`).call(d3.axisBottom(x).ticks(6).tickFormat(d3.format('d')).tickSizeOuter(0));
  rows.forEach((r, i) => {
    const y = m.t + i * rowH + rowH / 2;
    const g = svg.append('g').style('cursor', 'pointer').on('click', () => { location.hash = conceptHref(r.c.id).slice(1); });
    const lab = r.c.label;
    const lim = narrow ? 14 : 28;
    g.append('text').attr('x', m.l - 12).attr('y', y + 4).attr('text-anchor', 'end').style('fill', 'var(--fg)').style('font-family', 'var(--font-body)').style('font-size', '12.5px').text(lab.length > lim ? `${lab.slice(0, lim - 1)}…` : lab);
    const a = x(r.en);
    const b = x(r.o);
    const ln = g.append('line').attr('x1', a).attr('x2', a).attr('y1', y).attr('y2', y).style('stroke', 'var(--line-strong)').style('stroke-width', 3).style('stroke-linecap', 'round');
    g.append('circle').attr('cx', a).attr('cy', y).attr('r', 6).style('fill', 'var(--lang-en)');
    const c2 = g.append('circle').attr('cx', a).attr('cy', y).attr('r', 6).style('fill', langColor(r.lang));
    const tx = g.append('text').attr('x', Math.max(a, b) + 11).attr('y', y + 4).style('fill', 'var(--fg)').style('opacity', 0).text(`${r.lag >= 0 ? '+' : ''}${r.lag} yr`);
    const dur = REDUCED ? 0 : 700;
    ln.transition().delay(i * 70).duration(dur).attr('x2', b);
    c2.transition().delay(i * 70).duration(dur).attr('cx', b);
    tx.transition().delay(i * 70 + dur).duration(REDUCED ? 0 : 250).style('opacity', 1);
    g.on('pointerenter', (ev) => tip.show(`<div class="tt-title">${esc(r.c.label)}</div><div class="tt-row"><span>English</span><span>${r.en}</span></div><div class="tt-row"><span>${esc(langName(r.lang))}</span><span>${r.o}</span></div>`, ev))
      .on('pointermove', (ev) => tip.move(ev)).on('pointerleave', () => tip.hide());
  });
  const lg = svg.append('g').attr('transform', `translate(${m.l},12)`);
  lg.append('circle').attr('cx', 0).attr('cy', 0).attr('r', 5).style('fill', 'var(--lang-en)');
  lg.append('text').attr('x', 9).attr('y', 4).text('English');
  lg.append('circle').attr('cx', 78).attr('cy', 0).attr('r', 5).style('fill', 'var(--lang-zh)');
  lg.append('text').attr('x', 87).attr('y', 4).text('Chinese');
}

/* ---------- view: about ---------- */
function viewAbout() {
  const D = S.D;
  const page = h('div', { class: 'wrap page' });
  page.append(h('div', { class: 'section-title' }, h('h2', null, 'About this atlas'),
    h('p', null, '"Selective laser melting" became "laser powder bed fusion"; "orientation imaging microscopy" became "EBSD"; metallurgists writing in Chinese built their own vocabulary. A search under today\'s English term misses older and non-English work about the same thing. This project extracts terms from metallurgy papers, links the names that mean the same thing, and records when each name was used.')));

  const hasCounts = D.terms.some((t) => t.counts && Object.keys(t.counts).length);
  const hasLLM = D.terms.some((t) => t.provenance === 'llm');
  const hasLink = D.edges.some((e) => e.provenance === 'embedding' || e.provenance === 'llm');
  const steps = [
    ['Collect', `${corpusPhrase()}. Chinese papers from OpenAlex are next`, true],
    ['Clean', `One record per paper: language, year, ${(D.meta.sources || [])[0]?.text || 'title and abstract'}`, true],
    ['Match seed names', 'Hand-listed names and acronyms, counted per year', hasCounts],
    ['Extract with an LLM', 'Methods, materials and findings with evidence spans', hasLLM],
    ['Link names', 'Multilingual embeddings propose pairs; teammates review them', hasLink],
    ['Time-sequence model', 'Per-period word2vec aligned with Procrustes', !!D.drift],
    ['Cards, graph, site', 'Concept cards and the time-ordered graph you are reading', true],
  ];
  page.append(h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', null, 'Pipeline'), h('p', null, 'Steps run in this order. Steps marked planned have no output in the data yet.')),
    h('div', { class: 'pipeline' }, steps.map(([b, s, live]) => h('div', { class: `pstep ${live ? 'live' : 'todo'}` }, h('b', null, b), h('span', null, s))))));

  // corpus chart
  const langs = Object.keys(D.meta.docs_per_year || {});
  const cPanel = h('section', { class: 'panel' });
  page.append(cPanel);
  if (!langs.includes(S.about.lang)) S.about.lang = langs.includes('en') ? 'en' : langs[0];
  const paintCorpus = () => {
    cPanel.innerHTML = '';
    cPanel.append(h('div', { class: 'panel-head' }, h('div', { class: 'section-title' }, h('h3', null, 'What the corpus covers'),
      h('p', null, corpusCoverageNote())),
    langs.length > 1 ? h('select', { class: 'select', id: 'about-lang', 'aria-label': 'Language', onchange: (ev) => { S.about.lang = ev.target.value; paintCorpus(); } }, langs.map((l) => h('option', { value: l, selected: l === S.about.lang ? true : null }, langName(l)))) : null));
    if (!langs.length) { cPanel.append(h('div', { class: 'empty' }, 'No corpus statistics in meta.json yet.')); return; }
    const box = h('div');
    cPanel.append(box);
    requestAnimationFrame(() => drawCorpus(box, S.about.lang));
  };
  paintCorpus();
  onResize(paintCorpus);

  // hypotheses
  const h1c = D.concepts.find((c) => c.h1 && isNum(c.h1.crossover_year));
  page.append(h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', null, 'Hypotheses')),
    h('div', { class: 'hyps' },
      h('div', { class: 'hyp' }, h('span', { class: 'hid' }, 'H1 · Waves'), h('p', null, 'Terminology shifts happen in waves tied to events such as standards (ISO/ASTM 52900 in 2015) or new instruments, not gradually.'), h1c ? h('a', { href: '#findings' }, 'See the findings →') : null),
      h('div', { class: 'hyp' }, h('span', { class: 'hid' }, 'H2 · Adoption lag'), h('p', null, 'Chinese literature adopts English-origin terms after a measurable delay, and the way it adopts them (sound or meaning) differs by term.'), h('a', { href: '#languages' }, 'See languages →')),
      h('div', { class: 'hyp' }, h('span', { class: 'hid' }, 'H3 · Extraction quality'), h('p', null, 'Extraction tools work noticeably worse on older and non-English text. Measured as precision, recall and F1 by decade and language on a hand-annotated sample.'), h('span', { class: 'muted', style: 'font-size:var(--fs-sm)' }, 'Results appear after annotation.')))));

  page.append(h('div', { class: 'two-col' },
    h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', null, 'Data sources')),
      (D.meta.sources || []).length ? h('div', { class: 'sources' }, D.meta.sources.map((s) => h('div', null, h('b', null, s.name || s.id), h('div', { class: 'muted' }, [langName(s.lang), s.n_docs != null ? `${fmtInt(s.n_docs)} documents` : null, s.n_abstracts != null ? `${fmtInt(s.n_abstracts)} with abstracts` : null, s.text ? `matched in ${s.text}` : null].filter(Boolean).join(' · ')))))
        : h('div', { class: 'empty' }, 'No sources listed in meta.json.')),
    h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', null, 'Team')),
      h('div', { class: 'team' },
        h('div', null, h('b', null, 'Xiaochuan Li'), h('span', null, 'Pipeline, NLP')),
        h('div', null, h('b', null, 'Neemesh Yadav'), h('span', null, 'Pipeline, NLP')),
        h('div', null, h('b', null, 'Pawan Agrawal'), h('span', null, 'Data audit, annotation, MSE')),
        h('div', null, h('b', null, 'Brian Shin'), h('span', null, 'Data audit, annotation, MSE'))),
      h('p', { class: 'muted', style: 'font-size:var(--fs-sm);margin-top:14px' }, 'Group MLP, 11-811 Interdisciplinary NLP, Carnegie Mellon University, Fall 2026.'))));
  return page;
}

function drawCorpus(box, lang) {
  const D = S.D;
  const docs = (D.meta.docs_per_year || {})[lang] || {};
  const abs = (D.meta.abstracts_per_year || {})[lang] || {};
  const years = Object.keys(docs).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!years.length) { box.append(h('div', { class: 'empty' }, 'No yearly counts for this language.')); return; }
  const y0 = Math.max(years[0], 1940);
  const yrs = d3.range(y0, years[years.length - 1] + 1);
  const W = Math.max(300, box.clientWidth);
  const H = W < 560 ? 220 : 280;
  const m = { t: 16, r: 12, b: 28, l: 48 };
  const x = d3.scaleBand().domain(yrs).range([m.l, W - m.r]).padding(0.15);
  const max = d3.max(yrs, (y) => +(docs[y] || 0)) || 1;
  const y = d3.scaleLinear().domain([0, max * 1.05]).range([H - m.b, m.t]).nice();
  const svg = d3.select(box).append('svg').attr('class', 'chart').attr('viewBox', `0 0 ${W} ${H}`).attr('width', W).attr('height', H).attr('role', 'img').attr('aria-label', 'Documents and abstracts per year');
  svg.append('g').attr('class', 'grid').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(5).tickSize(-(W - m.l - m.r)).tickFormat(''));
  svg.append('g').attr('class', 'axis').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(5).tickFormat(d3.format('~s')).tickSizeOuter(0));
  svg.append('g').attr('class', 'axis').attr('transform', `translate(0,${H - m.b})`).call(d3.axisBottom(x).tickValues(yrs.filter((v) => v % 10 === 0)).tickSizeOuter(0));
  const bars = svg.append('g');
  bars.selectAll('rect.d').data(yrs).join('rect').attr('class', 'd').attr('x', (v) => x(v)).attr('width', x.bandwidth())
    .attr('y', (v) => y(+(docs[v] || 0))).attr('height', (v) => y(0) - y(+(docs[v] || 0))).style('fill', 'var(--line-strong)');
  bars.selectAll('rect.a').data(yrs).join('rect').attr('class', 'a').attr('x', (v) => x(v)).attr('width', x.bandwidth())
    .attr('y', (v) => y(+(abs[v] || 0))).attr('height', (v) => y(0) - y(+(abs[v] || 0))).style('fill', 'var(--accent)');
  svg.append('rect').attr('x', m.l).attr('y', m.t).attr('width', W - m.l - m.r).attr('height', H - m.t - m.b).style('fill', 'transparent')
    .on('pointermove', (ev) => {
      const [px] = d3.pointer(ev);
      const i = Math.floor((px - m.l) / x.step());
      const yr = yrs[Math.max(0, Math.min(yrs.length - 1, i))];
      tip.show(`<div class="tt-title">${yr}</div><div class="tt-row"><span>documents</span><span>${fmtInt(+(docs[yr] || 0))}</span></div><div class="tt-row"><span>with abstract</span><span>${fmtInt(+(abs[yr] || 0))}</span></div>`, ev);
    }).on('pointerleave', () => tip.hide());
  box.append(h('div', { class: 'legend' }, h('span', null, h('i', { style: 'background:var(--line-strong)' }), 'all documents'), h('span', null, h('i', { style: 'background:var(--accent)' }), 'with an abstract')));
}

/* ---------- corpus ---------- */
function corpusPhrase() {
  const src = (S.D.meta.sources || [])[0];
  if (!src) return 'no corpus listed';
  return `${src.name}; matched in ${src.text || 'title and abstract'}`;
}

function corpusCoverageNote() {
  const src = (S.D.meta.sources || [])[0] || {};
  if (src.id === 'fulltext') return 'Documents per year. Every document here has its full article text: structured XML from about 1995, OCR of scanned pages before that.';
  const dpy = (S.D.meta.docs_per_year || {}).en || {};
  const apy = (S.D.meta.abstracts_per_year || {}).en || {};
  let n = 0, a = 0;
  for (const [y, c] of Object.entries(dpy)) if (+y < 1990) { n += c; a += apy[y] || 0; }
  if (n && a / n < 0.5) return 'Documents per year, and how many of them have an abstract. Before 1990 most records are a title only, so trends for early decades rest on titles.';
  return 'Documents per year, and how many of them have an abstract.';
}

async function loadData() {
  const names = ['meta', 'concepts', 'terms', 'edges', 'drift'];
  const vals = await Promise.all(names.map(loadJSON));
  const raw = Object.fromEntries(names.map((n, i) => [n, vals[i]]));
  S.D = buildIndex(raw);
  if (S.seedSet !== 'all' && !hasLLMPairs()) S.seedSet = 'all';
  document.getElementById('mock-badge').hidden = !S.D.meta.mock;
  const foot = document.getElementById('footer-gen');
  foot.textContent = '';
  if (S.D.meta.generated_at) {
    const d = new Date(S.D.meta.generated_at);
    foot.textContent = `Data generated ${Number.isNaN(d.getTime()) ? S.D.meta.generated_at : d.toISOString().slice(0, 10)}${S.D.meta.mock ? ' · example data' : ''}`;
  }
  return !!(vals[1] || vals[2]);
}

function fillCorpusPicker() {
  const sel = document.getElementById('corpus-sel');
  if (!sel) return;
  sel.innerHTML = '';
  for (const c of S.corpora) {
    sel.append(h('option', { value: c.id, selected: c.id === S.corpus ? true : null }, c.short || c.label));
  }
  sel.title = (S.corpora.find((c) => c.id === S.corpus) || {}).description || '';
  sel.hidden = S.corpora.length < 2;
}

async function reloadData(sel) {
  sel.disabled = true;
  document.body.classList.add('is-switching');
  try {
    await loadData();
    S.lastRoute = null;
    render();
  } finally {
    sel.disabled = false;
    document.body.classList.remove('is-switching');
  }
}

function setupCorpusPicker() {
  const sel = document.getElementById('corpus-sel');
  if (!sel) return;
  fillCorpusPicker();
  sel.addEventListener('change', async () => {
    S.corpus = sel.value;
    sel.title = (S.corpora.find((c) => c.id === S.corpus) || {}).description || '';
    try { localStorage.setItem('atlas-corpus', S.corpus); } catch (e) { /* ignore */ }
    await reloadData(sel);
  });
}

function applySeedList(sl, preferredCorpus) {
  S.seedList = sl.id;
  S.base = sl.base || `data/${sl.id}`;
  S.corpora = sl.corpora;
  S.corpus = (S.corpora.find((c) => c.id === preferredCorpus) || S.corpora.find((c) => c.id === sl.default) || S.corpora[0]).id;
  const brand = document.querySelector('.brand-text');
  if (brand) {
    let sub = brand.querySelector('.brand-sub');
    if (!sub) { sub = h('span', { class: 'brand-sub' }); brand.append(sub); }
    sub.textContent = sl.title || sl.label;
  }
  document.title = `Terminology Atlas (${sl.label})`;
}

function setupSeedListPicker() {
  const sel = document.getElementById('seed-sel');
  if (!sel || S.seedLists.length < 2) return;
  sel.innerHTML = '';
  for (const sl of S.seedLists) {
    sel.append(h('option', { value: sl.id, selected: sl.id === S.seedList ? true : null, title: sl.description || '' }, sl.label));
  }
  sel.title = (S.seedLists.find((x) => x.id === S.seedList) || {}).description || '';
  sel.hidden = false;
  document.body.classList.add('has-seed-lists');
  sel.addEventListener('change', async () => {
    const sl = S.seedLists.find((x) => x.id === sel.value);
    applySeedList(sl, S.corpus);
    sel.title = sl.description || '';
    try { localStorage.setItem('atlas-seedlist', sl.id); localStorage.setItem('atlas-corpus', S.corpus); } catch (e) { /* ignore */ }
    fillCorpusPicker();
    await reloadData(sel);
  });
}

/* ---------- router ---------- */
function currentRoute() {
  let hsh = '';
  try { hsh = decodeURIComponent(location.hash.replace(/^#/, '')); } catch (e) { hsh = location.hash.replace(/^#/, ''); }
  if (hsh.startsWith('concept-')) return { name: 'concept', key: hsh.slice(8) };
  if (ROUTES.includes(hsh)) return { name: hsh };
  return { name: 'space' };
}
const VIEWS = { space: viewSpace, home: viewHome, findings: viewFindings, concept: viewConcept, graph: viewGraph, drift: viewDrift, languages: viewLanguages, about: viewAbout };
function render() {
  const r = currentRoute();
  for (const fn of S.cleanups.splice(0)) { try { fn(); } catch (e) { /* ignore */ } }
  tip.hide();
  document.querySelectorAll('.nav a').forEach((a) => {
    const on = a.dataset.route === r.name || (r.name === 'concept' && a.dataset.route === 'home');
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  const main = document.getElementById('main');
  main.innerHTML = '';
  let view;
  try {
    view = VIEWS[r.name](r);
  } catch (err) {
    console.error(err);
    view = h('div', { class: 'wrap page' }, h('div', { class: 'empty' }, h('strong', null, 'This view could not be drawn.'), `The data may not match the expected shape (${String(err && err.message || err)}).`));
  }
  view.classList.add('view-enter');
  main.append(view);
  const key = r.name + (r.key || '');
  if (S.lastRoute !== null && S.lastRoute !== key) {
    window.scrollTo({ top: 0, behavior: 'auto' });
    main.focus({ preventScroll: true });
  }
  S.lastRoute = key;
}

/* ---------- theme ---------- */
function setupTheme() {
  const root = document.documentElement;
  try {
    const saved = localStorage.getItem('atlas-theme');
    if (!root.hasAttribute('data-theme') && (saved === 'dark' || saved === 'light')) root.setAttribute('data-theme', saved);
  } catch (e) { /* storage unavailable */ }
  const effective = () => root.getAttribute('data-theme') || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const fire = () => { for (const fn of S.themeListeners) { try { fn(); } catch (e) { /* ignore */ } } };
  document.getElementById('theme-btn').addEventListener('click', () => {
    const next = effective() === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    try { localStorage.setItem('atlas-theme', next); } catch (e) { /* ignore */ }
  });
  new MutationObserver(fire).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', fire);
}

/* ---------- boot ---------- */
async function boot() {
  setupTheme();
  const main = document.getElementById('main');
  if (typeof d3 === 'undefined') {
    main.innerHTML = '';
    main.append(h('div', { class: 'wrap page' }, h('div', { class: 'empty' }, h('strong', null, 'The charting library did not load.'), 'Check the network connection and reload the page.')));
    return;
  }
  const index = await fetchJSON('data/corpora.json');
  let saved = null;
  let savedList = null;
  try { saved = localStorage.getItem('atlas-corpus'); savedList = localStorage.getItem('atlas-seedlist'); } catch (e) { /* storage unavailable */ }
  try { const ss = localStorage.getItem('atlas-seedset'); if (['all', 'seed', 'llm'].includes(ss)) S.seedSet = ss; } catch (e) { /* ignore */ }
  if (index && Array.isArray(index.seed_lists) && index.seed_lists.length) {
    S.seedLists = index.seed_lists;
    const sl = S.seedLists.find((x) => x.id === savedList) || S.seedLists.find((x) => x.id === index.default_seed_list) || S.seedLists[0];
    applySeedList(sl, saved);
    setupSeedListPicker();
    setupCorpusPicker();
  } else if (index && Array.isArray(index.corpora) && index.corpora.length) {
    S.corpora = index.corpora;
    S.corpus = (S.corpora.find((c) => c.id === saved) || S.corpora.find((c) => c.id === index.default) || S.corpora[0]).id;
    setupCorpusPicker();
  }
  const ok = await loadData();
  if (!ok) {
    main.innerHTML = '';
    main.append(h('div', { class: 'wrap page' }, h('div', { class: 'empty' }, h('strong', null, 'No data files found.'), 'The site expects data/meta.json, concepts.json, terms.json, edges.json and drift.json next to this page.')));
    return;
  }
  window.addEventListener('hashchange', render);
  render();
}
boot();
