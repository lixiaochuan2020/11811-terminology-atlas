/* 3D tag atlas (route #space). Every concept and every name is a floating tag.
   Two layouts, morphing into each other:
     Cloud    - concepts sit on a sphere; each concept's names cluster around it.
     Timeline - one lane per concept, x = first year the name appears in the corpus; Chinese names float on a
                layer in front; amber gates mark the naming events (standards, new instruments) that H1 tests.
   Tag size = papers that mention the name (log scale). Moving dots run along renamings, old name -> new name.
   Clicking a tag flies the camera to it and pops up a card with its numbers.
   Loaded on demand by app.js through mountSpace(). Needs WebGL; three.js comes from jsDelivr. */
/* global d3 */
import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js';

const TAU = Math.PI * 2;
const SPLIT = 1980; // timeline: years before this are drawn closer together
const XS_OLD = 2.4; const XS_NEW = 5.8; // world units per year before / after SPLIT
const LANE = 12; // timeline: lane spacing
const ZH_Z = 18; // timeline: depth of the Chinese layer
const T_SCALE = 0.9; // timeline: names are drawn a little smaller than in the cloud
const T_SCALE_C = 1.1; // timeline: concept headers a little larger
const R_CLOUD = 120;
const FONT_BODY = '"IBM Plex Sans", "Noto Sans SC", system-ui, sans-serif';
const FONT_DISPLAY = '"Archivo", "IBM Plex Sans", system-ui, sans-serif';
const FONT_ZH = '"Noto Sans SC", "IBM Plex Sans", system-ui, sans-serif';
const FONT_MONO = '"IBM Plex Mono", ui-monospace, monospace';
const FPX = 44; // font size on the tag canvases

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const xOfYear = (y) => (y - SPLIT) * (y < SPLIT ? XS_OLD : XS_NEW);
function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function angleLerp(a, b, t) {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return a + d * t;
}

async function fontsReady(zhText) {
  if (!document.fonts || !document.fonts.load) return;
  const loads = [`700 40px ${FONT_DISPLAY}`, `600 40px ${FONT_BODY}`, `500 40px ${FONT_BODY}`, `500 40px ${FONT_MONO}`]
    .map((f) => document.fonts.load(f));
  if (zhText) loads.push(document.fonts.load(`600 40px ${FONT_ZH}`, zhText));
  await Promise.race([Promise.allSettled(loads), new Promise((r) => setTimeout(r, 2500))]);
}

export async function mountSpace(stage, ctx) {
  const { D, h, cssVar, REDUCED } = ctx;
  const canvas = document.createElement('canvas');
  canvas.className = 'sp-canvas';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '3D view of concepts and their names as tags. Use the search box to open a tag by name.');
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  } catch (e) {
    const err = new Error('WebGL is not available in this browser.');
    err.code = 'webgl';
    throw err;
  }
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  stage.prepend(canvas);

  const zhText = D.terms.filter((t) => t.lang === 'zh').map((t) => t.surface).join('');
  await fontsReady(zhText);

  /* ---------- palette (read from the site's CSS tokens) ---------- */
  let P = null;
  function readPalette() {
    const v = (n, f) => cssVar(n) || f;
    const bg = v('--bg', '#0c1013');
    const c = new THREE.Color(bg);
    const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    P = {
      bg, dark: lum < 0.25,
      surface: v('--surface', '#141a1f'), surface2: v('--surface-2', '#1c232a'), fg: v('--fg', '#e3e7eb'),
      muted: v('--muted', '#96a2ad'), faint: v('--faint', '#6a7682'), line: v('--line', '#29323b'),
      lineStrong: v('--line-strong', '#3b4651'), accent: v('--accent', '#85a3f4'), accentInk: v('--accent-ink', '#0c1013'),
      en: v('--lang-en', '#85a3f4'), zh: v('--lang-zh', '#e48c52'), warn: v('--warn', '#e0a64a'), gold: v('--t1', '#e3c15c'),
    };
  }
  readPalette();

  /* ---------- nodes and links ---------- */
  // LLM-added concepts (docs/EXPANSION.md) are drawn only when they have a renaming H1 can test in this corpus;
  // the rest stay in the cards view, so the atlas keeps a readable size.
  const inAtlas = (c) => c.status !== 'llm' || (c.h1_all || []).some((r) => r.testable);
  const concepts = D.concepts.filter((c) => (D.termsByConcept.get(c.id) || []).length && inAtlas(c));
  const nHidden = D.concepts.filter((c) => (D.termsByConcept.get(c.id) || []).length && !inAtlas(c)).length;
  const NC = concepts.length;
  const laneOf = new Map(concepts.map((c, i) => [c.id, i]));
  const nodes = [];
  const byId = new Map();
  const add = (n) => { nodes.push(n); byId.set(n.id, n); return n; };
  for (const c of concepts) add({ id: c.id, kind: 'concept', c, label: c.label || c.id, lang: null, n: c.n_docs || 0, cid: c.id });
  for (const t of D.terms) {
    if (!laneOf.has(t.concept_id)) continue;
    add({ id: t.id, kind: 'term', t, label: t.surface || t.id, lang: t.lang, n: t.n_docs || 0, cid: t.concept_id, nodata: !(t.n_docs > 0) });
  }
  for (const n of nodes) {
    n.H = n.kind === 'concept' ? 7.4 : n.nodata ? 3.0 : 3.1 + 1.45 * Math.log10(1 + n.n);
    n.alpha = 1; n.hs = 1; n.ct = [0.5, 0.5];
  }
  const links = [];
  for (const e of D.edges) {
    const s = byId.get(e.source); const t = byId.get(e.target);
    if (s && t) links.push({ id: e.id, e, type: e.type, s, t, alpha: 1 });
  }
  for (const n of nodes) if (n.kind === 'term') links.push({ id: `m.${n.id}`, type: 'member', s: byId.get(n.cid), t: n, alpha: 1 });
  const nbr = new Map(nodes.map((n) => [n.id, new Set([n.id])]));
  for (const l of links) { nbr.get(l.s.id).add(l.t.id); nbr.get(l.t.id).add(l.s.id); }

  const h1ByEdge = new Map();
  const h1ByTerm = new Map();
  for (const c of concepts) {
    for (const r of c.h1_all || []) {
      h1ByEdge.set(r.edge_id, r);
      for (const id of [r.from, r.to]) { if (!h1ByTerm.has(id)) h1ByTerm.set(id, []); h1ByTerm.get(id).push(r); }
    }
  }
  const h1Links = new Set(links.filter((l) => l.type === 'renamed_to' && h1ByEdge.get(l.id)?.testable).map((l) => l.id));
  const h1Nodes = new Set();
  for (const l of links) if (h1Links.has(l.id)) { h1Nodes.add(l.s.id); h1Nodes.add(l.t.id); }

  /* ---------- tag textures ---------- */
  const meas = document.createElement('canvas').getContext('2d');
  const fontOf = (n) => (n.kind === 'concept' ? `700 ${FPX}px ${FONT_DISPLAY}`
    : `${n.nodata ? 500 : 600} ${FPX}px ${n.lang === 'zh' ? FONT_ZH : FONT_BODY}`);
  const PAD = 6; // canvas margin around the pill, px
  for (const n of nodes) {
    meas.font = fontOf(n);
    const tw = meas.measureText(n.label).width;
    const dot = n.kind === 'term' ? FPX * 0.62 : 0;
    n.cw = Math.ceil(tw + FPX * 1.2 + dot) + PAD * 2;
    n.chh = Math.ceil(FPX * 1.62) + PAD * 2;
    n.W = n.H * (n.cw / n.chh);
  }
  function drawTag(n) {
    const cv = document.createElement('canvas');
    cv.width = n.cw; cv.height = n.chh;
    const g = cv.getContext('2d');
    const x = PAD; const y = PAD; const w = n.cw - PAD * 2; const hh = n.chh - PAD * 2;
    const r = n.kind === 'concept' ? hh * 0.2 : hh / 2;
    g.beginPath();
    if (g.roundRect) g.roundRect(x, y, w, hh, r); else g.rect(x, y, w, hh);
    const langCol = n.lang === 'zh' ? P.zh : P.en;
    if (n.kind === 'concept') {
      g.fillStyle = P.accent; g.fill();
    } else {
      g.fillStyle = P.surface; g.globalAlpha = n.nodata ? 0.78 : 0.95; g.fill(); g.globalAlpha = 1;
      g.lineWidth = 3.5;
      g.strokeStyle = n.nodata ? P.faint : langCol;
      if (n.nodata) g.setLineDash([9, 7]);
      g.stroke();
      g.setLineDash([]);
      g.beginPath();
      g.arc(x + FPX * 0.62, y + hh / 2, FPX * 0.17, 0, TAU);
      g.fillStyle = n.nodata ? P.faint : langCol; g.fill();
    }
    g.font = fontOf(n);
    g.textBaseline = 'middle';
    g.fillStyle = n.kind === 'concept' ? P.accentInk : n.nodata ? P.muted : P.fg;
    const tx = x + FPX * 0.6 + (n.kind === 'term' ? FPX * 0.62 : 0);
    g.fillText(n.label, tx, y + hh / 2 + FPX * 0.04);
    return cv;
  }
  function textTexture(text, { color, font, pad = 4 }) {
    meas.font = font;
    const w = Math.ceil(meas.measureText(text).width) + pad * 2;
    const hh = Math.ceil(parseFloat(font.match(/(\d+)px/)[1]) * 1.4) + pad * 2;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = hh;
    const g = cv.getContext('2d');
    g.font = font; g.textBaseline = 'middle'; g.fillStyle = color;
    g.fillText(text, pad, hh / 2);
    return cv;
  }
  function eventTag(text) {
    const font = `600 ${FPX * 0.8}px ${FONT_BODY}`;
    meas.font = font;
    const tw = meas.measureText(text).width;
    const hh = Math.ceil(FPX * 1.3);
    const cv = document.createElement('canvas');
    cv.width = Math.ceil(tw + FPX) + PAD * 2; cv.height = hh + PAD * 2;
    const g = cv.getContext('2d');
    g.beginPath();
    if (g.roundRect) g.roundRect(PAD, PAD, cv.width - PAD * 2, hh, 6); else g.rect(PAD, PAD, cv.width - PAD * 2, hh);
    g.fillStyle = P.warn; g.fill();
    g.font = font; g.textBaseline = 'middle'; g.fillStyle = P.dark ? '#1a1206' : '#ffffff';
    g.fillText(text, PAD + FPX * 0.5, PAD + hh / 2 + 1);
    return cv;
  }
  function glowTexture() {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 64;
    const g = cv.getContext('2d');
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,255,255,0.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    return cv;
  }
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  function tex(cv) {
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = maxAniso;
    return t;
  }

  /* ---------- layouts ---------- */
  function layoutCloud() {
    const rand = rng(811);
    const turns = 3.4;
    concepts.forEach((c, i) => {
      const k = (i + 0.5) / NC;
      const y = 1 - 2 * k;
      const r = Math.sqrt(1 - y * y);
      const ph = k * turns * TAU;
      byId.get(c.id).pc = new THREE.Vector3(r * Math.sin(ph), y, r * Math.cos(ph)).multiplyScalar(R_CLOUD);
    });
    for (const n of nodes) {
      if (n.kind !== 'term') continue;
      const a = byId.get(n.cid).pc;
      n.pc = a.clone().add(new THREE.Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).multiplyScalar(30));
    }
    for (const n of nodes) n.rad = 0.5 * Math.hypot(n.W * 0.62, n.H) + 1.4;
    const N = nodes.length;
    const v = new THREE.Vector3();
    for (let it = 0; it < 360; it++) {
      for (let i = 0; i < N; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < N; j++) {
          const b = nodes[j];
          const dx = a.pc.x - b.pc.x; const dy = a.pc.y - b.pc.y; const dz = a.pc.z - b.pc.z;
          const min = a.rad + b.rad;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 >= min * min) continue;
          const d = Math.sqrt(d2) || 0.01;
          const f = ((min - d) / d) * 0.25;
          const wa = a.kind === 'concept' ? 0.3 : 1; const wb = b.kind === 'concept' ? 0.3 : 1;
          a.pc.x += dx * f * wa; a.pc.y += dy * f * wa; a.pc.z += dz * f * wa;
          b.pc.x -= dx * f * wb; b.pc.y -= dy * f * wb; b.pc.z -= dz * f * wb;
        }
      }
      for (const l of links) {
        if (l.type !== 'member' && !(l.s.cid === l.t.cid && l.s.kind === 'term')) continue;
        const rest = l.type === 'member' ? l.s.rad + l.t.rad * 0.7 + 3 : (l.s.rad + l.t.rad) * 0.9;
        v.subVectors(l.t.pc, l.s.pc);
        const d = v.length() || 0.01;
        const f = ((d - rest) / d) * (l.type === 'member' ? 0.06 : 0.02);
        l.t.pc.addScaledVector(v, -f);
        l.s.pc.addScaledVector(v, f * (l.s.kind === 'concept' ? 0.08 : 1));
      }
      for (const n of nodes) {
        const len = n.pc.length() || 1;
        const target = n.kind === 'concept' ? R_CLOUD : R_CLOUD + 4;
        const k = n.kind === 'concept' ? 0.4 : 0.05;
        n.pc.multiplyScalar(1 + (target / len - 1) * k);
      }
    }
  }

  const laneTop = ((NC - 1) / 2) * LANE;
  const laneY = (i) => laneTop - i * LANE;
  const yearOf = (n) => {
    if (n.kind === 'concept') return null;
    if (Number.isFinite(n.t.first_year)) return n.t.first_year;
    for (const l of links) {
      if (l.s === n && l.type === 'translation_of' && Number.isFinite(l.t.t?.first_year)) return l.t.t.first_year;
    }
    const c = byId.get(n.cid).c;
    return Number.isFinite(c.first_year) ? c.first_year : 2000;
  };
  const ROW_DY = [0, 3.6, -3.6, 1.8, -1.8, 5.4, -5.4];
  function layoutTime() {
    for (const c of concepts) {
      const n = byId.get(c.id);
      n.pt = new THREE.Vector3(xOfYear(1920), laneY(laneOf.get(c.id)), 0);
      n.ctT = [1, 0.5];
    }
    const groups = new Map();
    for (const n of nodes) {
      if (n.kind !== 'term') continue;
      n.yr = yearOf(n);
      const key = `${n.cid}|${n.lang === 'zh' ? 'zh' : 'en'}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(n);
    }
    for (const [key, ns] of groups) {
      const zh = key.endsWith('|zh');
      ns.sort((a, b) => a.yr - b.yr || b.n - a.n);
      const rows = [];
      for (const n of ns) {
        const x = xOfYear(n.yr);
        const hw = (n.W * T_SCALE) / 2;
        let k = rows.findIndex((right) => right < x - hw - 1);
        if (k < 0) { k = rows.length; rows.push(0); }
        rows[k] = x + hw;
        n.pt = new THREE.Vector3(x, laneY(laneOf.get(n.cid)) + ROW_DY[k % ROW_DY.length], (zh ? ZH_Z : 0) - k * 1.2);
        n.ctT = [0.5, 0.5];
      }
    }
  }
  layoutCloud();
  layoutTime();
  for (const n of nodes) { n.pos = n.pc.clone(); n.ctT = n.ctT || [0.5, 0.5]; }
  const timeBox = new THREE.Box3();
  for (const n of nodes) timeBox.expandByPoint(n.pt);
  timeBox.min.x -= Math.max(...nodes.filter((n) => n.kind === 'concept').map((n) => n.W * T_SCALE_C)); // headers extend left of their anchor
  const tScale = (n) => (n.kind === 'concept' ? T_SCALE_C : T_SCALE);
  const scaleNow = (n) => 1 + (tScale(n) - 1) * mix;

  /* ---------- scene ---------- */
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 1, 5000);
  scene.fog = new THREE.Fog(P.bg, 200, 900);
  renderer.setClearColor(P.bg, 1);

  const disposables = [];
  const keep = (o) => { disposables.push(o); return o; };
  const glowTex = keep(tex(glowTexture()));

  // dust
  const dustGeo = keep(new THREE.BufferGeometry());
  {
    const rand = rng(42);
    const arr = new Float32Array(900 * 3);
    for (let i = 0; i < 900; i++) {
      const u = rand() * 2 - 1; const th = rand() * TAU; const r = 520 + rand() * 900;
      const s = Math.sqrt(1 - u * u);
      arr.set([r * s * Math.cos(th), r * u, r * s * Math.sin(th)], i * 3);
    }
    dustGeo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
  }
  const dustMat = keep(new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0.6, depthWrite: false, fog: false }));
  scene.add(new THREE.Points(dustGeo, dustMat));

  // orbit rings around the cloud
  const ringGroup = new THREE.Group();
  const ringMat = keep(new THREE.LineBasicMaterial({ transparent: true, opacity: 0.18, depthWrite: false }));
  for (const [rx, rz, rr] of [[Math.PI / 2, 0, 1.32], [1.15, 0.5, 1.45], [1.95, -0.6, 1.58]]) {
    const pts = [];
    for (let i = 0; i <= 160; i++) { const a = (i / 160) * TAU; pts.push(new THREE.Vector3(Math.cos(a) * R_CLOUD * rr, Math.sin(a) * R_CLOUD * rr, 0)); }
    const geo = keep(new THREE.BufferGeometry().setFromPoints(pts));
    const ring = new THREE.Line(geo, ringMat);
    ring.rotation.set(rx, 0, rz);
    ringGroup.add(ring);
  }
  scene.add(ringGroup);

  // timeline furniture: decade grid, year labels, lane rails, event gates
  const timeGroup = new THREE.Group();
  scene.add(timeGroup);
  const timeMats = [];
  const gridMat = keep(new THREE.LineBasicMaterial({ transparent: true, opacity: 0.5, depthWrite: false }));
  timeMats.push([gridMat, 0.5]);
  const railMat = keep(new THREE.LineBasicMaterial({ transparent: true, opacity: 0.35, depthWrite: false }));
  timeMats.push([railMat, 0.35]);
  const yTop = laneY(0) + LANE * 0.8; const yBot = laneY(NC - 1) - LANE * 0.8;
  const xMinYear = 1925; const xMaxYear = 2026;
  {
    const pts = [];
    for (let yr = 1930; yr <= 2020; yr += 10) pts.push(new THREE.Vector3(xOfYear(yr), yTop, -6), new THREE.Vector3(xOfYear(yr), yBot, -6));
    const g = keep(new THREE.BufferGeometry().setFromPoints(pts));
    timeGroup.add(new THREE.LineSegments(g, gridMat));
    const rp = [];
    for (let i = 0; i < NC; i++) rp.push(new THREE.Vector3(xOfYear(xMinYear), laneY(i), -4), new THREE.Vector3(xOfYear(xMaxYear), laneY(i), -4));
    const rg = keep(new THREE.BufferGeometry().setFromPoints(rp));
    timeGroup.add(new THREE.LineSegments(rg, railMat));
  }
  const yearSprites = [];
  function buildYearLabels() {
    for (const s of yearSprites) { timeGroup.remove(s); s.material.map.dispose(); s.material.dispose(); }
    yearSprites.length = 0;
    for (let yr = 1930; yr <= 2020; yr += 10) {
      for (const yy of [yTop + 5, yBot - 5]) {
        const cv = textTexture(String(yr), { color: P.muted, font: `500 ${FPX}px ${FONT_MONO}` });
        const m = new THREE.SpriteMaterial({ map: tex(cv), transparent: true, depthWrite: false, fog: true });
        const s = new THREE.Sprite(m);
        const hgt = 4.2;
        s.scale.set(hgt * (cv.width / cv.height), hgt, 1);
        s.position.set(xOfYear(yr), yy, -6);
        s.renderOrder = 3;
        timeGroup.add(s);
        yearSprites.push(s);
      }
    }
    const cv = textTexture(`years before ${SPLIT} drawn closer together`, { color: P.faint, font: `500 ${FPX}px ${FONT_MONO}` });
    const m = new THREE.SpriteMaterial({ map: tex(cv), transparent: true, depthWrite: false, fog: true });
    const note = new THREE.Sprite(m);
    note.scale.set(3.2 * (cv.width / cv.height), 3.2, 1);
    note.center.set(0, 0.5);
    note.position.set(xOfYear(1930), yBot - 11, -6);
    note.renderOrder = 3;
    timeGroup.add(note);
    yearSprites.push(note);
  }
  const gates = [];
  function buildGates() {
    for (const gt of gates) {
      timeGroup.remove(gt.mesh, gt.edge, gt.label);
      gt.mesh.geometry.dispose(); gt.mesh.material.dispose(); gt.edge.geometry.dispose(); gt.edge.material.dispose();
      gt.label.material.map.dispose(); gt.label.material.dispose();
    }
    gates.length = 0;
    const events = (D.meta.events || []).filter((e) => Number.isFinite(e.year));
    const stackAt = new Map();
    for (const ev of events) {
      const ls = (ev.concepts || []).map((c) => laneOf.get(c)).filter((i) => i != null).sort((a, b) => a - b);
      if (!ls.length) continue;
      const runs = [];
      for (const i of ls) { const r = runs[runs.length - 1]; if (r && i === r[1] + 1) r[1] = i; else runs.push([i, i]); }
      runs.forEach((run, ri) => {
        const hgt = (run[1] - run[0] + 1) * LANE;
        const cy = (laneY(run[0]) + laneY(run[1])) / 2;
        const depth = ZH_Z + 14;
        const geo = new THREE.PlaneGeometry(depth, hgt);
        const mat = new THREE.MeshBasicMaterial({ color: P.warn, transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false, fog: true });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.rotation.y = Math.PI / 2;
        mesh.position.set(xOfYear(ev.year), cy, ZH_Z / 2);
        mesh.renderOrder = 0;
        const eg = new THREE.EdgesGeometry(geo);
        const em = new THREE.LineBasicMaterial({ color: P.warn, transparent: true, opacity: 0.7, depthWrite: false });
        const edge = new THREE.LineSegments(eg, em);
        edge.rotation.y = Math.PI / 2;
        edge.position.copy(mesh.position);
        const cv = eventTag(`${ev.year} · ${ev.label}`);
        const lm = new THREE.SpriteMaterial({ map: tex(cv), transparent: true, depthWrite: false, fog: true });
        const label = new THREE.Sprite(lm);
        const lh = 2.9;
        label.scale.set(lh * (cv.width / cv.height), lh, 1);
        label.center.set(0, 0.5);
        const key = run[0];
        const k = stackAt.get(key) || 0;
        stackAt.set(key, k + 1);
        label.position.set(xOfYear(ev.year), laneY(run[0]) + LANE * 0.5 + 2.2 + k * 3.4, ZH_Z / 2);
        label.renderOrder = 4;
        label.userData.event = ev;
        if (ri > 0) label.visible = false;
        timeGroup.add(mesh, edge, label);
        gates.push({ mesh, edge, label, ev });
      });
    }
  }

  // links
  const linkGroup = new THREE.Group();
  scene.add(linkGroup);
  const SEG = 18;
  const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3());
  for (const l of links) {
    if (l.type === 'renamed_to' || l.type === 'translation_of') {
      l.mat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, fog: true });
      l.obj = new THREE.Mesh(new THREE.BufferGeometry(), l.mat);
      l.tube = l.type === 'renamed_to' ? 0.42 : 0.2;
    } else {
      l.mat = new THREE.LineBasicMaterial({ transparent: true, depthWrite: false, fog: true });
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array((SEG + 1) * 3), 3));
      l.obj = new THREE.Line(g, l.mat);
    }
    l.obj.renderOrder = 1;
    l.obj.frustumCulled = false;
    l.p0 = new THREE.Vector3(); l.p1 = new THREE.Vector3(); l.p2 = new THREE.Vector3();
    linkGroup.add(l.obj);
    if (l.type === 'renamed_to') {
      l.dots = [0, 0.5].map((off) => {
        const m = new THREE.SpriteMaterial({ map: glowTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: true });
        const s = new THREE.Sprite(m);
        s.renderOrder = 2;
        s.userData.off = off;
        linkGroup.add(s);
        return s;
      });
    }
  }
  function linkBase(l) {
    switch (l.type) {
      case 'renamed_to': return [P.accent, 0.95];
      case 'translation_of': return [P.zh, 0.7];
      case 'same_as': return [P.muted, 0.55];
      case 'member': return [P.lineStrong, 0.4];
      default: return [P.faint, 0.45];
    }
  }
  function colorLinks() {
    for (const l of links) {
      const [col, op] = linkBase(l);
      l.mat.color.set(col);
      l.base = op;
      if (l.dots) for (const d of l.dots) d.material.color.set(P.accent);
    }
  }
  const tmpMid = new THREE.Vector3();
  const tmpB1 = new THREE.Vector3();
  const tmpB2 = new THREE.Vector3();
  function updateLinkGeometry(mix) {
    for (const l of links) {
      const a = l.s.pos; const b = l.t.pos;
      tmpMid.addVectors(a, b).multiplyScalar(0.5);
      const len = a.distanceTo(b);
      // cloud: bow outward from the sphere centre
      tmpB1.copy(tmpMid).normalize().multiplyScalar(len * (l.type === 'member' ? 0.12 : 0.28) + 1);
      // timeline: renamings arch toward the viewer, translations stay straight, other links bow behind the board
      if (l.type === 'renamed_to') tmpB2.set(0, 0, 5 + len * 0.2);
      else if (l.type === 'translation_of') tmpB2.set(0, 1.5, 0);
      else tmpB2.set(0, 0, -6 - len * 0.12);
      tmpB1.lerp(tmpB2, mix);
      l.p0.copy(a); l.p1.copy(tmpMid).add(tmpB1); l.p2.copy(b);
      curve.v0.copy(l.p0); curve.v1.copy(l.p1); curve.v2.copy(l.p2);
      if (l.tube) {
        l.obj.geometry.dispose();
        l.obj.geometry = new THREE.TubeGeometry(curve, 20, l.tube, 5, false);
      } else {
        const arr = l.obj.geometry.attributes.position.array;
        for (let i = 0; i <= SEG; i++) {
          const t = i / SEG; const u = 1 - t;
          arr[i * 3] = u * u * l.p0.x + 2 * u * t * l.p1.x + t * t * l.p2.x;
          arr[i * 3 + 1] = u * u * l.p0.y + 2 * u * t * l.p1.y + t * t * l.p2.y;
          arr[i * 3 + 2] = u * u * l.p0.z + 2 * u * t * l.p1.z + t * t * l.p2.z;
        }
        l.obj.geometry.attributes.position.needsUpdate = true;
      }
    }
  }

  // tags
  const tagGroup = new THREE.Group();
  scene.add(tagGroup);
  const sprites = [];
  for (const n of nodes) {
    const m = new THREE.SpriteMaterial({ transparent: true, depthWrite: false, fog: true });
    const s = new THREE.Sprite(m);
    s.userData.node = n;
    s.renderOrder = 5;
    n.sprite = s;
    tagGroup.add(s);
    sprites.push(s);
  }
  function paintTags() {
    for (const n of nodes) {
      const old = n.sprite.material.map;
      n.sprite.material.map = tex(drawTag(n));
      n.sprite.material.needsUpdate = true;
      if (old) old.dispose();
    }
  }
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, transparent: true, depthWrite: false, opacity: 0, fog: false }));
  halo.renderOrder = 4;
  scene.add(halo);

  function applyTheme() {
    readPalette();
    renderer.setClearColor(P.bg, 1);
    scene.fog.color.set(P.bg);
    dustMat.color.set(P.dark ? P.muted : P.faint);
    dustMat.opacity = P.dark ? 0.55 : 0.45;
    ringMat.color.set(P.lineStrong);
    gridMat.color.set(P.line);
    railMat.color.set(P.line);
    halo.material.color.set(P.accent);
    colorLinks();
    paintTags();
    buildYearLabels();
    buildGates();
    needsGeo = true;
  }

  /* ---------- HUD, legend, card ---------- */
  const hud = h('div', { class: 'sp-hud' });
  const nNames = nodes.filter((n) => n.kind === 'term').length;
  hud.append(
    h('p', { class: 'eyebrow' }, '3D atlas'),
    h('h1', { class: 'sp-title' }, `${nNames} names for ${NC} ideas`),
    ...(nHidden ? [h('p', { class: 'sp-hint' }, `${nHidden} more LLM-added concepts without a testable renaming are in Cards.`)] : []),
    h('p', { class: 'sp-hint' }, h('span', { class: 'sp-hint-long' }, 'Drag to turn · right-drag to pan · scroll to zoom · click a tag'), h('span', { class: 'sp-hint-short' }, 'Drag to turn · two fingers to pan and zoom · tap a tag')),
  );
  const segBtns = {};
  const seg = h('div', { class: 'seg sp-seg', role: 'group', 'aria-label': 'Layout' });
  for (const [k, lab] of [['cloud', 'Cloud'], ['time', 'Timeline']]) {
    segBtns[k] = h('button', { type: 'button', 'aria-pressed': k === 'cloud' ? 'true' : 'false', onclick: () => setLayout(k) }, lab);
    seg.append(segBtns[k]);
  }
  const h1Btn = h('button', { type: 'button', class: 'chip sp-chip', 'aria-pressed': 'false', title: 'Show only the renamings H1 tests', onclick: () => setH1(!h1On) },
    h('span', { class: 'dot', style: 'background:var(--accent)' }), `H1 renamings (${h1Links.size})`);
  hud.append(h('div', { class: 'sp-row' }, seg, h1Btn));
  const sInput = h('input', { type: 'search', class: 'sp-input', placeholder: 'Find a name or concept…', 'aria-label': 'Find a name or concept', autocomplete: 'off', spellcheck: 'false' });
  const sList = h('ul', { class: 'sp-results', role: 'listbox', hidden: true });
  hud.append(h('div', { class: 'sp-search' }, sInput, sList));

  const legend = h('div', { class: 'sp-legend', 'aria-label': 'Key' },
    h('span', { class: 'lg' }, h('i', { class: 'lg-tag concept' }), 'concept'),
    h('span', { class: 'lg' }, h('i', { class: 'lg-tag en' }), 'English name'),
    h('span', { class: 'lg' }, h('i', { class: 'lg-tag zh' }), 'Chinese name'),
    h('span', { class: 'lg' }, h('i', { class: 'lg-tag none' }), 'no counts yet'),
    h('span', { class: 'lg' }, h('i', { class: 'lg-line ren' }), 'renamed to (dots move old → new)'),
    h('span', { class: 'lg' }, h('i', { class: 'lg-line tr' }), 'translation'),
    h('span', { class: 'lg lg-time' }, h('i', { class: 'lg-gate' }), 'naming event'),
    h('span', { class: 'lg lg-note' }, 'Tag size = papers that use the name'),
  );
  const zoomIn = h('button', { type: 'button', class: 'sp-btn', 'aria-label': 'Zoom in', title: 'Zoom in', onclick: () => zoomBy(0.72) }, '+');
  const zoomOut = h('button', { type: 'button', class: 'sp-btn', 'aria-label': 'Zoom out', title: 'Zoom out', onclick: () => zoomBy(1.38) }, '−');
  const resetBtn = h('button', { type: 'button', class: 'sp-btn', 'aria-label': 'Reset view', title: 'Reset view', onclick: () => { deselect(); flyHome(); } },
    h('span', { html: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M2.5 8a5.5 5.5 0 1 0 1.7-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M2.2 1.8v3.4h3.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' }));
  const tools = h('div', { class: 'sp-tools' }, zoomIn, zoomOut, resetBtn);
  const leader = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  leader.setAttribute('class', 'sp-leader');
  leader.setAttribute('aria-hidden', 'true');
  leader.innerHTML = '<path class="ld-line" d=""/><circle class="ld-dot" r="5" cx="-20" cy="-20"/>';
  const ldLine = leader.querySelector('.ld-line');
  const ldDot = leader.querySelector('.ld-dot');
  const card = h('aside', { class: 'sp-card', hidden: true, role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'sp-card-title' });
  const evTip = h('div', { class: 'sp-evtip', hidden: true });
  stage.append(leader, hud, legend, tools, card, evTip);

  /* ---------- card content ---------- */
  const fmt = d3.format(',');
  const lnk = (id, extra) => {
    const n = byId.get(id);
    if (!n) return h('span', null, id);
    const cls = `sp-tag ${n.kind === 'concept' ? 'concept' : n.lang === 'zh' ? 'zh' : 'en'}${n.nodata ? ' none' : ''}`;
    return h('button', { type: 'button', class: cls, lang: n.lang === 'zh' ? 'zh' : null, onclick: () => select(id) }, n.label, extra || null);
  };
  function yearsChart(t, h1r) {
    const counts = t.counts || {};
    const yrs = Object.keys(counts).map(Number).filter(Number.isFinite);
    if (!yrs.length) return null;
    const W = 320; const H = 92; const m = { l: 4, r: 4, t: 12, b: 18 };
    const y0 = Math.min(d3.min(yrs), ...(h1r ? [h1r.nearest_event?.year].filter(Boolean) : [])) - 1;
    const y1 = Math.max(2026, d3.max(yrs));
    const x = d3.scaleLinear().domain([y0, y1]).range([m.l, W - m.r]);
    const mx = d3.max(yrs, (y) => counts[y]) || 1;
    const y = d3.scaleLinear().domain([0, mx]).range([H - m.b, m.t]);
    const svg = d3.create('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('class', 'sp-chart').attr('role', 'img')
      .attr('aria-label', `Papers per year that use ${t.surface}, ${d3.min(yrs)} to ${d3.max(yrs)}`);
    const bw = Math.max(1.2, (W - m.l - m.r) / (y1 - y0 + 1) - 0.8);
    svg.append('g').selectAll('rect').data(yrs).join('rect')
      .attr('x', (d) => x(d) - bw / 2).attr('width', bw).attr('y', (d) => y(counts[d])).attr('height', (d) => H - m.b - y(counts[d]))
      .attr('rx', 0.8).style('fill', t.lang === 'zh' ? 'var(--lang-zh)' : 'var(--lang-en)');
    const evs = (D.meta.events || []).filter((e) => (e.concepts || []).includes(t.concept_id) && e.year >= y0 && e.year <= y1);
    for (const e of evs) {
      svg.append('line').attr('x1', x(e.year)).attr('x2', x(e.year)).attr('y1', m.t - 6).attr('y2', H - m.b)
        .style('stroke', 'var(--warn)').style('stroke-dasharray', '3 2').style('stroke-width', 1.2);
      svg.append('text').attr('x', x(e.year) + 3).attr('y', m.t - 2).text(e.year).style('fill', 'var(--warn)');
    }
    svg.append('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', H - m.b + 0.5).attr('y2', H - m.b + 0.5).style('stroke', 'var(--line-strong)');
    const ticks = x.ticks(5).filter((v) => Number.isInteger(v));
    svg.append('g').selectAll('text').data(ticks).join('text').attr('x', (d) => x(d)).attr('y', H - 4).attr('text-anchor', 'middle').text((d) => d);
    svg.append('text').attr('x', W - m.r).attr('y', m.t - 2).attr('text-anchor', 'end').text(`max ${mx}/yr`);
    return svg.node();
  }
  function shareChart(r) {
    const s = r.share_new || {};
    const yrs = Object.keys(s).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    if (yrs.length < 2) return null;
    const W = 320; const H = 96; const m = { l: 26, r: 6, t: 10, b: 18 };
    const ev = r.nearest_event?.year;
    const y0 = Math.min(yrs[0], ev ?? yrs[0]) - 1;
    const y1 = Math.max(yrs[yrs.length - 1], ev ?? 0) + 1;
    const x = d3.scaleLinear().domain([y0, y1]).range([m.l, W - m.r]);
    const y = d3.scaleLinear().domain([0, 1]).range([H - m.b, m.t]);
    const svg = d3.create('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('class', 'sp-chart').attr('role', 'img')
      .attr('aria-label', `Share of the new name ${termLabel(r.to)} among the two names, by year`);
    svg.append('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(0.5)).attr('y2', y(0.5)).style('stroke', 'var(--line-strong)').style('stroke-dasharray', '2 3');
    svg.append('text').attr('x', m.l - 4).attr('y', y(0.5) + 4).attr('text-anchor', 'end').text('50%');
    svg.append('text').attr('x', m.l - 4).attr('y', y(1) + 4).attr('text-anchor', 'end').text('100');
    svg.append('text').attr('x', m.l - 4).attr('y', y(0) + 2).attr('text-anchor', 'end').text('0');
    if (ev != null) {
      svg.append('line').attr('x1', x(ev)).attr('x2', x(ev)).attr('y1', m.t - 4).attr('y2', H - m.b).style('stroke', 'var(--warn)').style('stroke-width', 1.4).style('stroke-dasharray', '3 2');
    }
    const rows = yrs.map((yy) => ({ yy, v: s[yy] }));
    svg.append('path').attr('d', d3.line().defined((d) => d.v != null).x((d) => x(d.yy)).y((d) => y(d.v)).curve(d3.curveMonotoneX)(rows))
      .style('fill', 'none').style('stroke', 'var(--accent)').style('stroke-width', 2);
    if (Number.isFinite(r.change_year)) {
      svg.append('circle').attr('cx', x(r.change_year)).attr('cy', y(s[r.change_year] ?? 0.5)).attr('r', 4).style('fill', 'var(--accent)').style('stroke', 'var(--surface)').style('stroke-width', 1.5);
    }
    svg.append('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', H - m.b + 0.5).attr('y2', H - m.b + 0.5).style('stroke', 'var(--line-strong)');
    svg.append('g').selectAll('text').data(x.ticks(5).filter(Number.isInteger)).join('text').attr('x', (d) => x(d)).attr('y', H - 4).attr('text-anchor', 'middle').text((d) => d);
    return svg.node();
  }
  const termLabel = (id) => byId.get(id)?.label || String(id).replace(/^t\.\w+\./, '').replace(/_/g, ' ');
  function h1Block(r) {
    const ev = r.nearest_event;
    const gap = r.gap_years;
    let verdict;
    if (!r.testable) verdict = h('p', { class: 'sp-small' }, `Too few papers to test (old ${r.n_old}, new ${r.n_new}; needs 10 each).`);
    else if (ev && Number.isFinite(gap)) {
      verdict = h('p', { class: 'sp-small' },
        h('strong', null, `Switched in ${r.change_year}`), `, ${Math.abs(gap)} year${Math.abs(gap) === 1 ? '' : 's'} ${gap >= 0 ? 'after' : 'before'} `,
        h('span', { class: 'sp-ev' }, `${ev.year} ${ev.label}`), '.', Math.abs(gap) <= 3 ? h('span', { class: 'sp-ok' }, ' Within 3 years.') : h('span', { class: 'sp-far' }, ' More than 3 years away.'));
    } else verdict = h('p', { class: 'sp-small' }, h('strong', null, `Switched in ${r.change_year}`), '. No naming event on our list for this concept.');
    return h('div', { class: 'sp-h1' },
      h('p', { class: 'sp-h1-pair' }, lnk(r.from), h('span', { class: 'sp-arrow', 'aria-label': 'renamed to' }, '→'), lnk(r.to)),
      verdict,
      shareChart(r),
      h('p', { class: 'sp-caption' }, 'Line: share of the new name, 3-year rolling. Dot: change point. Dashed: event.'));
  }
  function cardFor(n) {
    const out = [];
    const close = h('button', { type: 'button', class: 'sp-close', 'aria-label': 'Close', onclick: () => { deselect(); flyHome(); } }, '×');
    if (n.kind === 'concept') {
      const c = n.c;
      const ts = (D.termsByConcept.get(c.id) || []).slice().sort((a, b) => (b.n_docs || 0) - (a.n_docs || 0));
      const tax = c.taxonomy?.primary;
      out.push(h('div', { class: 'sp-head' },
        h('p', { class: 'eyebrow' }, `Concept${tax ? ` · ${tax} ${ctx.taxonomyName(tax) || ''}` : ''}`),
        h('h2', { id: 'sp-card-title' }, c.label), close));
      if (c.definition) out.push(h('p', { class: 'sp-def' }, c.definition));
      out.push(h('div', { class: 'sp-stats' },
        stat(ts.length, 'names'), stat(fmt(c.n_docs || 0), 'papers'), stat(c.first_year ?? '–', 'first year')));
      const rs = (c.h1_all || []).filter((r) => r.testable);
      if (rs.length) {
        out.push(h('h3', { class: 'sp-sub-h' }, rs.length === 1 ? 'Renaming tested for H1' : `${rs.length} renamings tested for H1`));
        out.push(h1Block(rs[0]));
        for (const r of rs.slice(1)) {
          out.push(h('p', { class: 'sp-h1-more' }, lnk(r.from), ' → ', lnk(r.to), h('span', { class: 'sp-small' },
            ` switched ${r.change_year}${r.nearest_event ? `, ${r.gap_years >= 0 ? '+' : ''}${r.gap_years} y from ${r.nearest_event.year}` : ''}`)));
        }
      }
      out.push(h('h3', { class: 'sp-sub-h' }, 'Names'));
      out.push(h('div', { class: 'sp-tags' }, ts.map((t) => lnk(t.id, t.n_docs ? h('span', { class: 'sp-n' }, fmt(t.n_docs)) : null))));
      out.push(h('a', { class: 'sp-open', href: ctx.conceptHref(c.id) }, 'Open the full concept page →'));
    } else {
      const t = n.t;
      const kind = `${ctx.langName(t.lang)} name${t.term_type ? ` · ${t.term_type}` : ''}${t.origin && t.origin !== 'native' ? ` · ${ctx.ORIGIN_LABEL[t.origin] || t.origin}` : ''}`;
      out.push(h('div', { class: 'sp-head' },
        h('p', { class: 'eyebrow' }, kind),
        h('h2', { id: 'sp-card-title', lang: t.lang === 'zh' ? 'zh' : null }, t.surface), close));
      const sub = [t.romanization, t.gloss_en ? `“${t.gloss_en}”` : null, (t.abbrevs || []).length ? `also ${t.abbrevs.join(', ')}` : null].filter(Boolean);
      if (sub.length) out.push(h('p', { class: 'sp-def' }, sub.join(' · ')));
      out.push(h('p', { class: 'sp-small' }, 'Concept: ', lnk(t.concept_id)));
      if (n.nodata) {
        out.push(h('p', { class: 'sp-empty' }, t.lang === 'zh' ? 'No counts yet. The Chinese corpus (H2) is not loaded.' : 'No paper in the corpus uses this name.'));
      } else {
        out.push(h('div', { class: 'sp-stats' },
          stat(fmt(t.n_docs || 0), 'papers'), stat(t.first_year ?? '–', 'first seen'), stat(t.peak_year ?? '–', 'peak year')));
        const chart = yearsChart(t);
        if (chart) out.push(chart);
      }
      const rs = h1ByTerm.get(t.id) || [];
      if (rs.length) {
        out.push(h('h3', { class: 'sp-sub-h' }, 'H1 renaming'));
        for (const r of rs) out.push(h1Block(r));
      }
      const rel = (D.edgesByNode.get(t.id) || []).filter((e) => byId.has(e.source) && byId.has(e.target));
      if (rel.length) {
        out.push(h('h3', { class: 'sp-sub-h' }, 'Links'));
        out.push(h('ul', { class: 'sp-rel' }, rel.map((e) => {
          const out2 = e.source === t.id;
          const other = out2 ? e.target : e.source;
          const word = out2 ? (ctx.EDGE_LABEL[e.type] || e.type) : ({ renamed_to: 'renamed from', translation_of: 'translated as', broader: 'narrower than', depends_on: 'needed by' }[e.type] || ctx.EDGE_LABEL[e.type] || e.type);
          return h('li', null, h('span', { class: 'sp-rel-w' }, `${word}${e.type === 'renamed_to' && e.year ? ` (${e.year})` : ''}`), lnk(other));
        })));
      }
      const ex = (t.examples || [])[0];
      if (ex) {
        out.push(h('h3', { class: 'sp-sub-h' }, 'Earliest example'));
        const title = ex.url ? h('a', { href: ex.url, target: '_blank', rel: 'noopener' }, ex.title || ex.doc_id) : h('span', null, ex.title || ex.doc_id);
        out.push(h('div', { class: 'sp-ex' }, h('p', { class: 'sp-ex-t' }, title, h('span', { class: 'sp-small' }, ` · ${ex.year ?? ''}`)),
          ex.snippet ? h('p', { class: 'sp-ex-s', html: ctx.safeSnippet(ex.snippet) }) : null));
      }
      out.push(h('a', { class: 'sp-open', href: ctx.conceptHref(t.concept_id) }, 'Open the full concept page →'));
    }
    return out;
  }
  function stat(v, lab) { return h('div', { class: 'sp-stat' }, h('b', { class: 'num' }, String(v)), h('span', null, lab)); }

  /* ---------- camera ---------- */
  const cam = { target: new THREE.Vector3(), dist: 420, theta: 0.5, phi: 1.36 };
  let fly = null;
  const vel = { th: 0, ph: 0 };
  let lastUser = performance.now();
  let W = 1; let H = 1;
  let shift = { x: 0, y: 0 }; let shiftGoal = { x: 0, y: 0 };
  const narrow = () => W < 720;
  // the part of the stage not covered by the HUD (left on desktop, top on phones); the scene is centred in it
  function restShift(lay = layout) {
    if (narrow()) return { x: 0, y: -Math.min(H * 0.4, hud.offsetHeight + 16) * 0.85 };
    return { x: -(hud.offsetWidth + 28) * (lay === 'time' ? 0.95 : 0.5), y: 0 };
  }
  function fitDist(halfW, halfH, depth, sh) {
    // the view offset renders a (W+|sx|) x (H+|sy|) virtual view; the vertical FOV spans its full height
    const effW = Math.max(160, W - Math.abs(sh.x)); const effH = Math.max(160, H - Math.abs(sh.y));
    const Hf = H + Math.abs(sh.y);
    const tv = Math.tan((camera.fov * Math.PI) / 360);
    return Math.max((halfW * Hf) / (effW * tv), (halfH * Hf) / (effH * tv)) * 1.04 + depth;
  }
  function homeView(lay) {
    const sh = restShift(lay);
    if (lay === 'cloud') {
      const r = R_CLOUD + 34;
      return { target: new THREE.Vector3(0, 0, 0), dist: fitDist(r, r, r * 0.55, sh), theta: cam.theta, phi: 1.38 };
    }
    const c = timeBox.getCenter(new THREE.Vector3());
    const s = timeBox.getSize(new THREE.Vector3());
    return { target: new THREE.Vector3(c.x, c.y, ZH_Z / 3), dist: fitDist(s.x / 2 + 6, s.y / 2 + 10, 20, sh), theta: -0.16, phi: 1.4 };
  }
  function startFly(to, dur = 1100) {
    fly = { from: { target: cam.target.clone(), dist: cam.dist, theta: cam.theta, phi: cam.phi }, to, t0: performance.now(), dur: REDUCED ? 1 : dur };
    vel.th = 0; vel.ph = 0;
  }
  function flyHome() { startFly(homeView(layout), 1000); }
  function zoomBy(f) { fly = null; cam.dist = clamp(cam.dist * f, 6, 1600); lastUser = performance.now(); }
  function applyCamera() {
    const sp = Math.sin(cam.phi);
    camera.position.set(cam.target.x + cam.dist * sp * Math.sin(cam.theta), cam.target.y + cam.dist * Math.cos(cam.phi), cam.target.z + cam.dist * sp * Math.cos(cam.theta));
    camera.lookAt(cam.target);
    // positive shift moves the scene left/up (card open), negative moves it right/down (clear of the HUD)
    if (Math.abs(shift.x) > 0.5 || Math.abs(shift.y) > 0.5) {
      camera.setViewOffset(W + Math.abs(shift.x), H + Math.abs(shift.y), Math.max(0, shift.x), Math.max(0, shift.y), W, H);
    }
    else if (camera.view && camera.view.enabled) camera.clearViewOffset();
    scene.fog.near = cam.dist * 0.55;
    scene.fog.far = cam.dist * 2.1 + 120;
  }

  /* ---------- layout + highlight state ---------- */
  let layout = 'cloud';
  let mix = 0; let mixFrom = 0; let mixTo = 0; let mixT0 = 0;
  let needsGeo = true;
  let sel = null; let hover = null; let h1On = false;
  let focus = null;
  function setLayout(k) {
    if (k === layout) return;
    layout = k;
    for (const [kk, b] of Object.entries(segBtns)) b.setAttribute('aria-pressed', kk === k ? 'true' : 'false');
    stage.classList.toggle('is-time', k === 'time');
    mixFrom = mix; mixTo = k === 'time' ? 1 : 0; mixT0 = performance.now();
    if (sel) flyToNode(sel); else { shiftGoal = restShift(); startFly(homeView(layout), 1400); }
  }
  function setH1(on) {
    h1On = on;
    h1Btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (on && layout !== 'time') setLayout('time');
  }
  function targetPos(n) {
    // where the node will be once the current layout tween ends
    return mixTo === 1 ? n.pt : n.pc;
  }
  function flyToNode(n) {
    const p = targetPos(n);
    const s = mixTo === 1 ? tScale(n) : 1;
    // keep the tag at most ~60% of the free width (beside the card, or above it on phones)
    const vt = Math.tan((camera.fov * Math.PI) / 360);
    const fullH = H + Math.abs(shiftGoal.y);
    const freeW = narrow() ? W * 0.8 : Math.max(240, W - Math.max(0, shiftGoal.x)) * 0.6;
    const dFit = (n.W * s * (fullH / 2)) / (freeW * vt);
    const dist = clamp(Math.max(34 + n.W * s * 1.5 + n.H * s * 4, dFit), 50, 320);
    let theta; let phi;
    if (mixTo === 0) {
      // cloud: swing round so the tag faces the camera
      theta = Math.atan2(p.x, p.z);
      phi = clamp(Math.acos(clamp(p.y / (p.length() || 1), -1, 1)), 0.35, Math.PI - 0.35);
    } else {
      // timeline: keep looking at the board from the front
      theta = clamp(cam.theta, -0.75, 0.75);
      phi = clamp(cam.phi, 1.05, 1.75);
    }
    startFly({ target: p.clone(), dist, theta, phi }, 1150);
  }
  function select(id) {
    const n = typeof id === 'string' ? byId.get(id) : id;
    if (!n) return;
    sel = n;
    focus = new Set(nbr.get(n.id));
    if (n.kind === 'term') for (const l of links) if (l.type !== 'member' && (l.s === n || l.t === n)) { focus.add(l.s.id); focus.add(l.t.id); }
    card.innerHTML = '';
    card.append(...cardFor(n));
    card.hidden = false;
    stage.classList.add('has-card');
    card.classList.remove('pop');
    void card.offsetWidth;
    card.classList.add('pop');
    card.scrollTop = 0;
    measureShift();
    flyToNode(n);
    sList.hidden = true;
  }
  function deselect() {
    sel = null; focus = null;
    card.hidden = true;
    stage.classList.remove('has-card');
    shiftGoal = restShift();
  }
  function measureShift() {
    if (card.hidden) { shiftGoal = restShift(); return; }
    if (narrow()) shiftGoal = { x: 0, y: Math.min(H * 0.64, card.offsetHeight + 12) };
    else shiftGoal = { x: card.offsetWidth + 24, y: 0 };
  }
  function nodeTarget(n) {
    if (sel) return focus.has(n.id) ? 1 : 0.1;
    if (h1On) return h1Nodes.has(n.id) ? 1 : n.kind === 'concept' ? 0.35 : 0.1;
    if (hover) return nbr.get(hover.id).has(n.id) ? 1 : 0.3;
    return 1;
  }
  function linkTarget(l) {
    const memberDim = l.type === 'member' ? 1 - mix : 1;
    if (sel) return ((l.s === sel || l.t === sel) ? 1 : (l.type !== 'member' && focus.has(l.s.id) && focus.has(l.t.id) ? 0.5 : 0.04)) * memberDim;
    if (h1On) return (h1Links.has(l.id) ? 1 : 0.04) * memberDim;
    if (hover) return ((l.s === hover || l.t === hover) ? 1 : 0.12) * memberDim;
    return memberDim;
  }

  /* ---------- search ---------- */
  const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const searchable = nodes.map((n) => ({ n, keys: [n.label, ...(n.t?.variants || []), ...(n.t?.abbrevs || []), n.t?.romanization, n.t?.gloss_en].filter(Boolean).map(norm) }));
  let sIdx = -1; let sHits = [];
  function runSearch() {
    const q = norm(sInput.value.trim());
    sList.innerHTML = '';
    sIdx = -1;
    if (!q) { sList.hidden = true; sHits = []; return; }
    sHits = searchable.map((e) => {
      let best = 99;
      for (const k of e.keys) { const i = k.indexOf(q); if (i === 0) best = Math.min(best, 0); else if (i > 0) best = Math.min(best, 1); }
      return { e, best };
    }).filter((x) => x.best < 99).sort((a, b) => a.best - b.best || b.e.n.n - a.e.n.n).slice(0, 7).map((x) => x.e.n);
    if (!sHits.length) { sList.append(h('li', { class: 'sp-noresult' }, 'No match')); sList.hidden = false; return; }
    sHits.forEach((n, i) => {
      sList.append(h('li', { role: 'option', id: `sp-opt-${i}`, onmousedown: (ev) => { ev.preventDefault(); select(n); sInput.blur(); } },
        h('span', { class: `dot`, style: `background:${n.kind === 'concept' ? 'var(--accent)' : n.lang === 'zh' ? 'var(--lang-zh)' : 'var(--lang-en)'}` }),
        h('span', { lang: n.lang === 'zh' ? 'zh' : null }, n.label),
        h('span', { class: 'sp-small' }, n.kind === 'concept' ? 'concept' : byId.get(n.cid).label)));
    });
    sList.hidden = false;
  }
  sInput.addEventListener('input', runSearch);
  sInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      if (!sHits.length) return;
      ev.preventDefault();
      sIdx = (sIdx + (ev.key === 'ArrowDown' ? 1 : -1) + sHits.length) % sHits.length;
      [...sList.children].forEach((li, i) => li.setAttribute('aria-selected', i === sIdx ? 'true' : 'false'));
    } else if (ev.key === 'Enter') {
      const n = sHits[Math.max(0, sIdx)];
      if (n) { select(n); sInput.blur(); }
    } else if (ev.key === 'Escape') { sInput.value = ''; runSearch(); }
  });
  sInput.addEventListener('blur', () => setTimeout(() => { sList.hidden = true; }, 120));
  sInput.addEventListener('focus', () => { if (sInput.value) runSearch(); });

  /* ---------- pointer input ---------- */
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const pointers = new Map();
  let down = null; let pinch0 = 0; let mid0 = null; let panMode = false;
  const panV = new THREE.Vector3();
  function pan(dx, dy) {
    const k = (2 * cam.dist * Math.tan((camera.fov * Math.PI) / 360)) / (H + Math.abs(shift.y));
    panV.setFromMatrixColumn(camera.matrixWorld, 0); cam.target.addScaledVector(panV, -dx * k);
    panV.setFromMatrixColumn(camera.matrixWorld, 1); cam.target.addScaledVector(panV, dy * k);
  }
  canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());
  function pickAt(cx, cy, objs = sprites) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(objs, false);
    for (const hh of hits) {
      if (hh.object.userData.node && hh.object.userData.node.alpha > 0.05) return hh.object.userData.node;
      if (hh.object.userData.event && hh.object.visible && mix > 0.5) return hh.object.userData.event;
    }
    return null;
  }
  canvas.addEventListener('pointerdown', (ev) => {
    canvas.setPointerCapture(ev.pointerId);
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    fly = null; lastUser = performance.now();
    if (pointers.size === 1) {
      down = { x: ev.clientX, y: ev.clientY, t: performance.now(), moved: 0 };
      panMode = ev.pointerType === 'mouse' && (ev.button === 2 || ev.shiftKey || ev.ctrlKey || ev.metaKey);
    }
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch0 = Math.hypot(a.x - b.x, a.y - b.y);
      mid0 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (down) down.moved = 99;
    }
  });
  canvas.addEventListener('pointermove', (ev) => {
    const p = pointers.get(ev.pointerId);
    if (!p) {
      if (ev.pointerType === 'mouse') hoverPending = { x: ev.clientX, y: ev.clientY };
      return;
    }
    const dx = ev.clientX - p.x; const dy = ev.clientY - p.y;
    p.x = ev.clientX; p.y = ev.clientY;
    lastUser = performance.now();
    if (pointers.size === 1 && panMode) {
      if (down) down.moved += Math.abs(dx) + Math.abs(dy);
      pan(dx, dy);
      vel.th = 0; vel.ph = 0;
    } else if (pointers.size === 1) {
      if (down) down.moved += Math.abs(dx) + Math.abs(dy);
      const k = 0.0058;
      cam.theta -= dx * k; cam.phi = clamp(cam.phi - dy * k, 0.12, Math.PI - 0.12);
      vel.th = -dx * k; vel.ph = -dy * k;
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch0 > 0 && d > 0) cam.dist = clamp(cam.dist * (pinch0 / d), 6, 1600);
      pinch0 = d;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (mid0) pan(mid.x - mid0.x, mid.y - mid0.y);
      mid0 = mid;
    }
  });
  const endPointer = (ev) => {
    if (!pointers.has(ev.pointerId)) return;
    pointers.delete(ev.pointerId);
    if (pointers.size < 2) mid0 = null;
    if (pointers.size === 0) panMode = false;
    if (pointers.size === 0 && down) {
      const click = down.moved < 7 && performance.now() - down.t < 600;
      down = null;
      if (click) {
        vel.th = 0; vel.ph = 0;
        const hit = pickAt(ev.clientX, ev.clientY, [...sprites, ...gates.map((g) => g.label)]);
        if (hit && hit.id) select(hit);
        else if (hit && hit.year) showEvent(hit, ev.clientX, ev.clientY);
        else if (sel) { deselect(); flyHome(); }
      }
    }
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('pointerleave', () => { hoverPending = null; hover = null; canvas.style.cursor = ''; });
  canvas.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    fly = null; lastUser = performance.now();
    const dy = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY;
    cam.dist = clamp(cam.dist * Math.exp(dy * 0.0011), 6, 1600);
  }, { passive: false });
  canvas.addEventListener('dblclick', () => { deselect(); flyHome(); });
  let hoverPending = null;
  function showEvent(ev, cx, cy) {
    const r = stage.getBoundingClientRect();
    evTip.innerHTML = '';
    evTip.append(h('strong', null, `${ev.year} · ${ev.label}`), h('span', null, ev.detail || ''));
    evTip.hidden = false;
    evTip.style.left = `${clamp(cx - r.left + 12, 8, r.width - 280)}px`;
    evTip.style.top = `${clamp(cy - r.top + 12, 8, r.height - 120)}px`;
    clearTimeout(showEvent.t);
    showEvent.t = setTimeout(() => { evTip.hidden = true; }, 6000);
  }
  const onKey = (ev) => {
    if (ev.key === 'Escape' && sel && document.activeElement !== sInput) { deselect(); flyHome(); }
  };
  window.addEventListener('keydown', onKey);

  /* ---------- resize / visibility ---------- */
  function resize() {
    const r = stage.getBoundingClientRect();
    W = Math.max(1, Math.round(r.width)); H = Math.max(1, Math.round(r.height));
    renderer.setSize(W, H, false);
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
    measureShift();
  }
  const ro = new ResizeObserver(() => resize());
  ro.observe(stage);
  let visible = true;
  const io = new IntersectionObserver((es) => { visible = es[0].isIntersecting; }, { threshold: 0 });
  io.observe(stage);

  /* ---------- frame loop ---------- */
  applyTheme();
  resize();
  shiftGoal = restShift(); shift = { ...shiftGoal };
  Object.assign(cam, homeView('cloud'));
  cam.dist *= 1.35; // start a little further out and glide in
  startFly(homeView('cloud'), 1800);
  let raf = 0; let last = performance.now();
  const dotPos = new THREE.Vector3();
  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(64, now - last); last = now;
    if (!visible || document.hidden) return;

    // layout tween
    if (mix !== mixTo) {
      const t = REDUCED ? 1 : clamp((now - mixT0) / 1400, 0, 1);
      mix = mixFrom + (mixTo - mixFrom) * ease(t);
      if (t >= 1) mix = mixTo;
      needsGeo = true;
    }
    if (needsGeo) {
      for (const n of nodes) {
        n.pos.lerpVectors(n.pc, n.pt, mix);
        n.ct[0] = 0.5 + (n.ctT[0] - 0.5) * mix;
      }
      updateLinkGeometry(mix);
      needsGeo = false;
    }

    // camera
    if (fly) {
      const t = clamp((now - fly.t0) / fly.dur, 0, 1);
      const k = ease(t);
      cam.target.lerpVectors(fly.from.target, fly.to.target, k);
      cam.dist = Math.exp(Math.log(fly.from.dist) + (Math.log(fly.to.dist) - Math.log(fly.from.dist)) * k);
      cam.theta = angleLerp(fly.from.theta, fly.to.theta, k);
      cam.phi = fly.from.phi + (fly.to.phi - fly.from.phi) * k;
      if (t >= 1) fly = null;
    } else if (pointers.size === 0) {
      cam.theta += vel.th; cam.phi = clamp(cam.phi + vel.ph, 0.12, Math.PI - 0.12);
      vel.th *= 0.92; vel.ph *= 0.92;
      if (!REDUCED && !sel && layout === 'cloud' && now - lastUser > 2500) cam.theta += dt * 0.00006;
    }
    if (sel && mix !== mixTo && fly == null) cam.target.copy(sel.pos);
    shift.x += (shiftGoal.x - shift.x) * Math.min(1, dt * 0.012);
    shift.y += (shiftGoal.y - shift.y) * Math.min(1, dt * 0.012);
    applyCamera();

    // hover (mouse only, once per frame)
    if (hoverPending && pointers.size === 0) {
      const hit = pickAt(hoverPending.x, hoverPending.y, [...sprites, ...gates.map((g) => g.label)]);
      hoverPending = null;
      const hn = hit && hit.id ? hit : null;
      if (hn !== hover) hover = hn;
      canvas.style.cursor = hit ? 'pointer' : '';
    }

    // tags
    const fk = Math.min(1, dt * 0.01);
    for (const n of nodes) {
      n.alpha += (nodeTarget(n) - n.alpha) * fk;
      const hsT = n === hover || n === sel ? 1.14 : 1;
      n.hs += (hsT - n.hs) * fk * 1.5;
      const s = scaleNow(n) * n.hs;
      n.sprite.scale.set(n.W * s, n.H * s, 1);
      n.sprite.center.set(n.ct[0], n.ct[1]);
      n.sprite.position.copy(n.pos);
      n.sprite.material.opacity = n.alpha;
    }
    // links
    for (const l of links) {
      l.alpha += (linkTarget(l) - l.alpha) * fk;
      l.mat.opacity = l.base * l.alpha;
      l.obj.visible = l.mat.opacity > 0.01;
      if (l.dots) {
        l.dots.forEach((d, i) => {
          const t = REDUCED ? 0.3 + i * 0.4 : ((now * 0.00022 + d.userData.off + (l.id.length % 7) * 0.13) % 1);
          curve.v0.copy(l.p0); curve.v1.copy(l.p1); curve.v2.copy(l.p2);
          curve.getPoint(t, dotPos);
          d.position.copy(dotPos);
          const sz = 2.6 + (l.alpha > 0.5 ? 0.6 : 0);
          d.scale.set(sz, sz, 1);
          d.material.opacity = Math.min(1, l.alpha * 1.1) * Math.sin(Math.PI * t) ** 0.6;
          d.visible = d.material.opacity > 0.02;
        });
      }
    }
    // halo on the selected tag
    if (sel) {
      const pulse = REDUCED ? 1 : 1 + 0.06 * Math.sin(now * 0.004);
      const s = scaleNow(sel);
      halo.position.copy(sel.pos);
      halo.center.set(sel.ct[0], sel.ct[1]);
      halo.scale.set(sel.W * s * 1.5 * pulse, sel.H * s * 3.2 * pulse, 1);
      halo.material.opacity += ((P.dark ? 0.55 : 0.35) - halo.material.opacity) * fk;
    } else halo.material.opacity += (0 - halo.material.opacity) * fk;
    halo.visible = halo.material.opacity > 0.01;

    // furniture
    ringGroup.visible = mix < 0.99;
    ringMat.opacity = 0.18 * (1 - mix);
    if (!REDUCED) ringGroup.rotation.y += dt * 0.00003;
    timeGroup.visible = mix > 0.01;
    gridMat.opacity = 0.5 * mix; railMat.opacity = 0.35 * mix;
    for (const s of yearSprites) s.material.opacity = mix;
    for (const g of gates) {
      const on = h1On || !sel || (sel && (g.ev.concepts || []).includes(sel.cid));
      const a = mix * (on ? 1 : 0.25);
      g.mesh.material.opacity = 0.11 * a; g.edge.material.opacity = 0.75 * a; g.label.material.opacity = a;
    }

    renderer.render(scene, camera);
    drawLeader();
  }
  const proj = new THREE.Vector3();
  function drawLeader() {
    if (!sel || card.hidden) { ldLine.setAttribute('d', ''); ldDot.setAttribute('cx', -20); return; }
    const sc = scaleNow(sel) * sel.hs;
    if (narrow()) proj.setFromMatrixColumn(camera.matrixWorld, 1).multiplyScalar(-sel.H * sc * 0.5);
    else proj.setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(sel.W * sc * (1 - sel.ct[0]));
    proj.add(sel.pos).project(camera);
    if (proj.z > 1) { ldLine.setAttribute('d', ''); return; }
    const x = ((proj.x + 1) / 2) * W; const y = ((1 - proj.y) / 2) * H;
    const sr = stage.getBoundingClientRect(); const cr = card.getBoundingClientRect();
    let tx; let ty;
    if (narrow()) { tx = clamp(x, cr.left - sr.left + 24, cr.right - sr.left - 24); ty = cr.top - sr.top; }
    else { tx = cr.left - sr.left; ty = clamp(y, cr.top - sr.top + 24, cr.bottom - sr.top - 24); }
    const midX = narrow() ? x : (x + tx) / 2;
    ldLine.setAttribute('d', narrow() ? `M${x},${y} L${tx},${ty}` : `M${x},${y} C${midX},${y} ${midX},${ty} ${tx},${ty}`);
    ldDot.setAttribute('cx', x); ldDot.setAttribute('cy', y);
  }
  raf = requestAnimationFrame(frame);
  // small hook for automated checks: screen position of a tag, and the current state
  stage.spProbe = {
    screenOf(id) { const n = byId.get(id); if (!n) return null; proj.copy(n.pos).project(camera); const r = canvas.getBoundingClientRect(); return { x: r.left + ((proj.x + 1) / 2) * W, y: r.top + ((1 - proj.y) / 2) * H, z: proj.z }; },
    state() { return { layout, mix, sel: sel && sel.id, dist: Math.round(cam.dist), flying: !!fly }; },
    setLayout,
  };

  return {
    onTheme() { applyTheme(); },
    destroy() {
      cancelAnimationFrame(raf);
      ro.disconnect(); io.disconnect();
      window.removeEventListener('keydown', onKey);
      clearTimeout(showEvent.t);
      for (const n of nodes) { n.sprite.material.map?.dispose(); n.sprite.material.dispose(); }
      for (const l of links) { l.obj.geometry.dispose(); l.mat.dispose(); if (l.dots) for (const d of l.dots) d.material.dispose(); }
      for (const s of yearSprites) { s.material.map.dispose(); s.material.dispose(); }
      for (const g of gates) { g.mesh.geometry.dispose(); g.mesh.material.dispose(); g.edge.geometry.dispose(); g.edge.material.dispose(); g.label.material.map.dispose(); g.label.material.dispose(); }
      halo.material.dispose();
      for (const d of disposables) d.dispose?.();
      renderer.dispose();
      renderer.forceContextLoss?.();
      canvas.remove();
    },
  };
}
