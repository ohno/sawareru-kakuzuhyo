// Decay graph (daughters, parents, chains) and its 3D visualisation (animated arcs + floating tags).
import * as THREE from 'three';
import { modeShift, isFission, modeCategory, modeLabel, arcColor, nuclideKey, fmtBranch, fmtShare, nucText, isoText, fmtHalfLife } from './nuclear.js';
import { EMPH } from './chart.js';
import { makeTextSprite } from './sprites.js';
import { tr } from './i18n.js';

// how thick an arrow is drawn for a branching ratio (%), on a logarithmic scale; unknown ratios in between
const branchWeight = (val) => (val === null ? 0.35 : Math.min(1, Math.max(0.12, (Math.log10(val) + 3) / 5)));
/** the ratio of branch d as written on an arrow: NUBASE's, or the share left to the β daughter (see netBeta) */
export const branchLabel = (d) => (d.incl === undefined ? fmtBranch(d.raw) : fmtShare(d.lo, d.hi));

// β-delayed emission. NUBASE's β⁻ ratio (β⁺, or EC where no β⁺ is listed) counts every β decay, those followed by
// the emission of particles or by fission included, and gives those (β⁻n, β⁻2n, …, β⁺p, …, β⁺SF) as parts of it:
// ¹¹Li is β⁻ 100 % with β⁻n 86.3 %, β⁻2n 4.1 %, …, so that only about 6 % stays ¹¹Be. The arrows and the main path go
// by that share (netBeta); the panel lists NUBASE's ratios as they are.
const DELAYED = {
  'B-': ['B-n', 'B-2n', 'B-3n', 'B-4n', 'B-p', 'B-d', 'B-t', 'B-A', 'B-SF'],
  'B+': ['B+p', 'B+2p', 'B+3p', 'B+A', 'B+pA', 'B+SF', 'ECSF'],
};
/** the β ratio (an entry of `out`) that the delayed branch of mode `mode` is part of */
const betaOf = (out, mode) => out.find((x) => (x.mode === 'B-' ? DELAYED['B-'] : x.mode === 'B+' || x.mode === 'EC' ? DELAYED['B+'] : []).includes(mode));

/**
 * The share (%) of the β decays of nuclide nuc (its NUBASE entry m) that end on the β daughter itself: the β ratio less
 * its delayed branches, as a range { lo, hi }, never below 0. A delayed branch with a value (= or ~) is taken off as
 * it is; an upper limit (<) takes off from nothing to the limit, a lower limit (>) from the limit to the whole β ratio,
 * and a branch without a value (?) from nothing to the whole: ²²O, β⁻ 100 % with β⁻n < 22 %, leaves 78–100 % to ²²F.
 * Null when there is no delayed branch, or the β ratio itself has no value (or only a limit).
 * Returns { lo, hi, delayed: the delayed branches (NUBASE entries) } .
 */
function netBeta(nuc, m) {
  const [mode, op, val] = m;
  const modes = nuc.d;
  const plus = mode === 'B+' || (mode === 'EC' && !modes.some((x) => x[0] === 'B+'));
  const group = mode === 'B-' ? DELAYED['B-'] : plus ? DELAYED['B+'] : null;
  if (!group || val === null || (op !== '=' && op !== '~')) return null;
  const delayed = modes.filter((x) => group.includes(x[0]));
  if (!delayed.length) return null;
  let lo = val, hi = val;
  for (const [, o, v] of delayed) {
    const [least, most] = v === null ? [0, val] : o === '<' ? [0, v] : o === '>' ? [v, val] : [v, v];
    lo -= most;
    hi -= least;
  }
  return { lo: Math.max(0, lo), hi: Math.max(0, hi), delayed };
}

/** what a ratio as NUBASE writes it allows, as a range of % { lo, hi }: '=' and '~' a value, '<' and '>' a limit */
function rangeOf(op, val) {
  if (val === null) return { lo: 0, hi: 100 };
  if (op === '<') return { lo: 0, hi: val };
  if (op === '>') return { lo: val, hi: 100 };
  return { lo: val, hi: val };
}

/**
 * Whether branch d is surely the largest of `among`: no other can be as large, by the ranges of their ratios. Not so
 * for ²³¹Am, β⁺ = 50(40) % beside α = 50(40) %, nor for ²³⁰Np, α and β⁺ without a value: either could be the larger.
 */
const surelyLargest = (d, among) => among.every((o) => o === d || o.hi < d.lo || (o.hi === d.lo && (o.lo < o.hi || d.lo < d.hi)));
/**
 * The main branch: the one surely the largest, or else the one with the largest known ratio (the main route then takes
 * it as one example of a path, step flag `unsure`). The first also finds a branch without a value that the others leave
 * the most to (NUBASE2020's ²³²Pu: EC with no value beside α < 20 %, at least 80 %).
 */
const mainOf = (all) => all.find((d) => surelyLargest(d, all)) ?? all.reduce(larger);

// The data are those of ground states, but a few β decays are known to go almost wholly to an isomer of the daughter.
// ²³⁴Th: its β⁻ decay goes to ²³⁴ᵐPa (1.16 min), which decays on to ²³⁴U; the ground state of ²³⁴Pa (6.70 h) gets only
// the isomer's 0.16 % of isomeric transition. Only decays checked in the literature are listed here: for the others,
// which level the decay goes to is not in the data, and nothing is guessed.
const FEEDS_ISOMER = new Map([[nuclideKey(90, 144), { mode: 'B-', f: 'm' }]]);
// of two branches, the one with the larger known ratio (the first one when neither is known)
const larger = (best, d) => (d.val !== null && (best.val === null || d.val > best.val) ? d : best);
// when a nucleus plays several parts in the picture, the ring it gets: the selection first, the fission region last
const EMPH_RANK = [EMPH.fragment, EMPH.chain, EMPH.parent, EMPH.daughter, EMPH.selected];

export class DecayGraph {
  constructor(nuclides) {
    this.nuclides = nuclides;
    this.index = new Map(nuclides.map((n, i) => [nuclideKey(n.z, n.n), i]));
    this.memo = new Map();
    this.parentIndex = new Map();
    nuclides.forEach((_, i) => {
      for (const d of this.daughters(i)) {
        if (d.to < 0) continue;
        if (!this.parentIndex.has(d.to)) this.parentIndex.set(d.to, []);
        this.parentIndex.get(d.to).push({ from: i, d, mode: d.mode, val: d.val, op: d.op, cat: d.cat });
      }
    });
  }

  /** index of the nuclide (Z, N), or -1 */
  find(z, n) {
    return this.index.get(nuclideKey(z, n)) ?? -1;
  }

  /** direct decay products of nuclide i */
  daughters(i) {
    if (!this.memo.has(i)) this.memo.set(i, this.computeDaughters(i));
    return this.memo.get(i);
  }

  /** the main branch (mainOf): surely the largest, or the one with the largest known ratio, or the first listed one */
  largest(i) {
    const all = this.daughters(i);
    return all.length ? mainOf(all) : null;
  }

  /** the main branch of those that are not fission (null when fission is all there is) */
  largestDecay(i) {
    const decays = this.daughters(i).filter((d) => !d.fission);
    return decays.length ? mainOf(decays) : null;
  }

  /** the decay a nucleus most likely follows: its largest branch, or null when that is fission */
  dominant(i) {
    const best = this.largest(i);
    return best && !best.fission ? best : null;
  }

  /** whether the largest branch of nuclide i is surely the largest, by the ranges of the ratios (²³⁰Np: no) */
  largestSure(i) {
    const best = this.largest(i);
    return !best || surelyLargest(best, this.daughters(i));
  }

  /** whether branch d of nuclide i passes the branching-ratio threshold (%); the main branch always does */
  keepBranch(i, d, minBranch) {
    if (this.nuclides[i].st) return false; // e.g. "A ?" on 206Pb: allowed by energy but never observed
    if (d.incl !== undefined && d.val === 0) return d === this.largest(i); // nothing left once the delayed ones are off (⁸B)
    if (minBranch <= 0 || (d.val !== null && d.val >= minBranch)) return true;
    return d === this.largest(i);
  }

  shownDaughters(i, minBranch) {
    return this.daughters(i).filter((d) => this.keepBranch(i, d, minBranch));
  }

  computeDaughters(i) {
    const nuc = this.nuclides[i];
    const out = [];
    for (const m of nuc.d || []) {
      const [mode, op, val] = m;
      if (mode === 'IT') continue;
      const cat = modeCategory(mode);
      if (isFission(mode)) {
        out.push({ mode, op, val, cat, fission: true, raw: m, to: -1, fragments: fissionFragments(nuc), ...rangeOf(op, val) });
        continue;
      }
      const shift = modeShift(mode);
      if (!shift) continue;
      const z = nuc.z + shift[0], n = nuc.n + shift[1];
      const d = { mode, op, val, cat, z, n, to: this.find(z, n), raw: m, ...rangeOf(op, val) };
      // a β decay with delayed branches: its share without them, NUBASE's own ratio kept as incl (and in raw)
      const net = netBeta(nuc, m);
      if (net) Object.assign(d, { op: net.lo === net.hi ? '~' : '≤', val: net.hi, lo: net.lo, hi: net.hi, incl: val, delayed: net.delayed });
      // one arrow per daughter: NUBASE gives β⁺ both as a whole (B+, or EC where no B+ is listed) and in its parts
      // (e+ and EC): ²²Na, β⁺ 100 % = e⁺ 90.57 % + EC 9.43 %, all to ²²Ne. The largest stays; the others are its `parts`.
      const same = out.findIndex((x) => !x.fission && x.z === z && x.n === n);
      if (same < 0) {
        out.push(d);
        continue;
      }
      const keep = larger(out[same], d), part = keep === d ? out[same] : d;
      keep.parts = [...(keep.parts || []), part.raw, ...(part.parts || [])];
      out[same] = keep;
    }
    // A ratio without a value is bounded by the others, as the branches share out all the decays (100 %): it is at most
    // what they leave at least, and at least what they leave at most (NUBASE2020's ²³²Pu: EC with no value beside α < 20 %
    // is at least 80 %). Where the β ratio could not be taken net of its delayed branches (netBeta), they are parts of it: they
    // do not count in that share, the β ratio is at least their sum, and a delayed branch without a value is at most
    // the β ratio. That β ratio is then compared with the others by what it leaves to its own daughter.
    const netted = new Set(out.flatMap((x) => x.delayed || []));
    const partsOf = new Map();
    for (const x of out) {
      const beta = netted.has(x.raw) ? null : betaOf(out, x.mode);
      if (beta) partsOf.set(beta, [...(partsOf.get(beta) || []), x]);
    }
    const sum = (list, key) => list.reduce((s, x) => s + x[key], 0);
    const shares = out.filter((x) => ![...partsOf.values()].some((parts) => parts.includes(x)));
    for (const [beta, parts] of partsOf) beta.lo = Math.max(beta.lo, sum(parts, 'lo'));
    for (const d of shares) if (d.val === null) d.hi = Math.max(0, 100 - (sum(shares, 'lo') - d.lo));
    for (const d of shares) if (d.val === null) d.lo = Math.max(d.lo, 100 - (sum(shares, 'hi') - d.hi));
    for (const [beta, parts] of partsOf) {
      for (const p of parts) if (p.val === null) p.hi = beta.hi;
      [beta.lo, beta.hi] = [Math.max(0, beta.lo - sum(parts, 'hi')), Math.max(0, beta.hi - sum(parts, 'lo'))];
    }
    return out;
  }

  /** the isomer of the daughter (an entry of its `iso`) that branch d of nuclide i is known to go to, or null */
  isomerFed(i, d) {
    const nuc = this.nuclides[i];
    const via = i >= 0 && d ? FEEDS_ISOMER.get(nuclideKey(nuc.z, nuc.n)) : null;
    if (!via || d.mode !== via.mode || d.to < 0) return null;
    return (this.nuclides[d.to].iso || []).find((x) => x.f === via.f) || null;
  }

  parents(i) {
    return this.parentIndex.get(i) || [];
  }

  /** breadth-first decay tree down to stable nuclei (branches >= minBranch %, plus the main one) */
  chain(start, { minBranch = 1, maxEdges = 90 } = {}) {
    const edges = [];
    const depthOf = new Map([[start, 0]]);
    const queue = [start];
    while (queue.length && edges.length < maxEdges) {
      const i = queue.shift();
      const nuc = this.nuclides[i];
      if (nuc.st) continue;
      const dom = this.dominant(i);
      for (const d of this.daughters(i)) {
        if (d.fission || d.to < 0) continue;
        if (d !== dom && !this.keepBranch(i, d, minBranch)) continue;
        edges.push({ from: i, to: d.to, mode: d.mode, cat: d.cat, val: d.val, op: d.op, depth: depthOf.get(i) });
        if (!depthOf.has(d.to)) {
          depthOf.set(d.to, depthOf.get(i) + 1);
          queue.push(d.to);
        }
      }
    }
    return { edges, nodes: depthOf };
  }

  /** nuclei that decay into `start`, going back `generations` steps (only branches passing the threshold) */
  ancestors(start, { generations = 2, minBranch = 1, maxEdges = 160 } = {}) {
    const edges = [];
    const genOf = new Map([[start, 0]]);
    let frontier = [start];
    for (let gen = 1; gen <= generations && frontier.length; gen++) {
      const next = [];
      for (const j of frontier) {
        for (const p of this.parents(j)) {
          if (!this.keepBranch(p.from, p.d, minBranch)) continue;
          if (genOf.has(p.from) && genOf.get(p.from) < gen) continue; // already reached by a shorter route
          edges.push({ from: p.from, to: j, mode: p.mode, cat: p.cat, val: p.val, op: p.op, raw: p.d.raw, gen });
          if (!genOf.has(p.from)) {
            genOf.set(p.from, gen);
            next.push(p.from);
          }
          if (edges.length >= maxEdges) return { edges, nodes: genOf, truncated: true };
        }
      }
      frontier = next;
    }
    return { edges, nodes: genOf, truncated: false };
  }

  /**
   * One path to a stable (or last known) nucleus, by route:
   *   'avoid' (default) — at each step the largest branch other than spontaneous fission, so the path stays in the
   *                       decay chain the diagram draws (e.g. ²⁶²Db: α 48 % rather than SF 52 %);
   *   'main'            — at each step the largest branch, fission included.
   * When the 'avoid' route runs into a nucleus with no decay data (e.g. ²⁷⁸Bh → ²⁷⁴Db by α), the 'main' route is
   * used instead. A step whose branch is not surely the largest of those it was chosen from is flagged `unsure`
   * (surelyLargest): the path is then one example. Where fission is taken (or is the only way on), the path goes on from one typical fragment (step flagged
   * `fission`): the heavy peak (A ≈ 140), or half the nucleus for the symmetric fission above A ≈ 256, with the
   * charge of the unchanged-charge-distribution estimate. Real fission gives a wide spread of fragments and emits
   * neutrons, so that part is only a guide.
   */
  mainPath(start, { route = 'avoid', maxSteps = 60 } = {}) {
    if (route === 'avoid') {
      const path = this.mainPath(start, { route: 'strict-avoid', maxSteps });
      const last = path.at(-1);
      if (last.idx < 0 || !this.nuclides[last.idx].st) return this.mainPath(start, { route: 'main', maxSteps });
      return path;
    }
    const path = [{ idx: start, via: null }];
    const seen = new Set([start]);
    let i = start;
    for (let s = 0; s < maxSteps; s++) {
      if (this.nuclides[i].st) break;
      const d = route === 'main' ? this.dominant(i) : this.largestDecay(i);
      const all = this.daughters(i);
      if (!d) {
        const f = this.largest(i);
        if (!f || !f.fission) break;
        const frag = f.fragments[0];
        const j = this.find(frag.z, frag.n);
        const unsure = !surelyLargest(f, all);
        if (j < 0 || seen.has(j)) {
          path.push({ idx: -1, via: f, z: frag.z, n: frag.n, fission: true, unsure });
          break;
        }
        path.push({ idx: j, via: f, fission: true, unsure });
        seen.add(j);
        i = j;
        continue;
      }
      const unsure = !surelyLargest(d, route === 'main' ? all : all.filter((x) => !x.fission));
      if (d.to < 0) {
        path.push({ idx: -1, via: d, z: d.z, n: d.n, unsure });
        break;
      }
      if (seen.has(d.to)) break;
      path.push({ idx: d.to, via: d, unsure });
      seen.add(d.to);
      i = d.to;
    }
    return path;
  }
}

/** rough location of the fission-fragment peaks (asymmetric below A≈256, symmetric above) */
function fissionFragments(nuc) {
  const A = nuc.a, Z = nuc.z;
  const peaks = A >= 256 || A < 200 ? [A / 2 - 1] : [140, A - 140 - 3];
  return peaks.map((af) => {
    const zf = Math.round((Z * af) / A);
    return { a: Math.round(af), z: zf, n: Math.round(af) - zf };
  });
}

// ---------- 3D visualisation ----------
const arcVertex = /* glsl */ `
  uniform float uScale;
  uniform float uRadius;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec3 c = position - normal * uRadius;
    vec3 p = c + normal * uRadius * uScale;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;
const arcFragment = /* glsl */ `
  uniform vec3 uColor;
  uniform float uTime;
  uniform float uLen;
  uniform float uOpacity;
  uniform float uDotted;
  uniform float uScale;
  varying vec2 vUv;
  void main() {
    float s = fract(vUv.x * uLen * 0.45 - uTime * 1.4);
    float pulse = smoothstep(0.0, 0.12, s) * smoothstep(0.55, 0.35, s);
    vec3 col = mix(uColor, vec3(1.0), pulse * (uDotted > 0.5 ? 0.3 : 0.55));
    // dotted line for decays INTO the selected nucleus (parents); dot spacing follows the on-screen thickness
    if (uDotted > 0.5 && fract(vUv.x * uLen * 2.4 / uScale) > 0.45) discard;
    gl_FragColor = vec4(col, uOpacity);
  }
`;

export class DecayViz {
  constructor(scene, chart, graph) {
    this.chart = chart;
    this.graph = graph;
    this.group = new THREE.Group();
    this.group.renderOrder = 5;
    scene.add(this.group);
    this.arcs = [];
    this.heads = [];
    this.tags = [];
    this.scale = 1;
    // name tags that belong to a display mode (LLFP, MA, Nh, …); they outlive clear()
    this.calloutGroup = new THREE.Group();
    scene.add(this.calloutGroup);
    this.callouts = [];
    this.headGeo = new THREE.ConeGeometry(1, 1, 18);
    this.headGeo.translate(0, -0.5, 0); // tip at origin, pointing +y
  }

  clear() {
    for (const o of [...this.group.children]) {
      this.group.remove(o);
      if (o.geometry && o.geometry !== this.headGeo) o.geometry.dispose();
      if (o.material) o.material.dispose();
    }
    this.arcs = [];
    this.heads = [];
    this.tags = [];
  }

  topOf(i, z, n) {
    const nuc = i >= 0 ? this.chart.nuclides[i] : null;
    const h = i >= 0 ? Math.max(0, this.chart.targetHeightOf(i)) : 0.2;
    return new THREE.Vector3(nuc ? nuc.n : n, h + 0.06, nuc ? -nuc.z : -z);
  }

  /**
   * Draws decays of nuclide i. Returns a Map(instanceIndex -> EMPH code) for the chart.
   */
  show(i, { chain = true, generations = 2, minBranch = 1, route = 'avoid' } = {}) {
    this.clear();
    const g = this.graph;
    const emph = new Map();
    const setE = (idx, code) => {
      if (idx < 0) return;
      const prev = emph.get(idx);
      if (prev === undefined || EMPH_RANK.indexOf(code) > EMPH_RANK.indexOf(prev)) emph.set(idx, code);
    };
    const nuc = this.chart.nuclides[i];
    const sel = this.topOf(i);
    this.focus = sel;

    if (chain) {
      const { edges } = g.chain(i, { minBranch });
      for (const e of edges) {
        if (e.depth === 0) continue;
        this.addArc(this.topOf(e.from), this.topOf(e.to), e.cat, { radius: 0.07, opacity: 0.8, weight: branchWeight(e.val) });
        setE(e.to, EMPH.chain);
        setE(e.from, EMPH.chain);
      }
      // the stable end of the main path (not when it went on through a fission fragment: that is only a guide)
      const path = g.mainPath(i, { route });
      const last = path.at(-1);
      if (!path.some((s) => s.fission) && last.idx >= 0 && last.idx !== i && this.chart.nuclides[last.idx].st) {
        const p = this.topOf(last.idx);
        this.addTag(`${nucText(this.chart.nuclides[last.idx])} ${tr('安定', 'stable')}`, p.clone().add(new THREE.Vector3(0, 0.9, 0)), {
          px: 15, bg: '#232326', color: '#ffffff', prio: 3,
        });
      }
    }

    // ancestors: dotted arcs, fainter for each generation further back
    if (generations > 0) {
      const { edges } = g.ancestors(i, { generations, minBranch });
      const tagged = new Set();
      for (const e of edges) {
        const from = this.topOf(e.from);
        this.addArc(from, this.topOf(e.to), e.cat, {
          radius: e.gen === 1 ? 0.085 : 0.065, opacity: e.gen === 1 ? 0.9 : 0.65, weight: branchWeight(e.val), dotted: true,
        });
        setE(e.from, EMPH.parent);
        if (tagged.has(e.from)) continue;
        tagged.add(e.from);
        this.addTag(`${nucText(this.chart.nuclides[e.from])}`, from.clone().add(new THREE.Vector3(0, 0.8, 0)), {
          px: e.gen === 1 ? 13 : 11.5, bg: e.gen === 1 ? 'rgba(40,90,200,0.9)' : 'rgba(40,90,200,0.62)', color: '#fff', prio: 3 + e.gen,
        });
      }
    }

    const tagGroups = new Map(); // one tag per daughter nucleus, even if several modes lead there
    for (const d of g.shownDaughters(i, minBranch)) {
      const color = arcColor(d.cat);
      const label = `${modeLabel(d.mode)} ${branchLabel(d)}`;
      if (d.fission) {
        d.fragments.forEach((f, k) => {
          const fi = g.find(f.z, f.n);
          const to = this.topOf(fi, f.z, f.n);
          this.addArc(sel, to, d.cat, { radius: 0.11, opacity: 0.8, weight: branchWeight(d.val), apexTag: k === 0 ? tr(`${label}（分裂片の目安）`, `${label} (typical fragments)`) : null });
          for (let da = -6; da <= 6; da++) {
            const af = f.a + da;
            const zc = (nuc.z * af) / nuc.a;
            for (let z = Math.floor(zc - 1.5); z <= Math.ceil(zc + 1.5); z++) setE(g.find(z, af - z), EMPH.fragment);
          }
        });
        continue;
      }
      const to = this.topOf(d.to, d.z, d.n);
      this.addArc(sel, to, d.cat, { radius: 0.13, opacity: d.val === null ? 0.75 : 1, weight: branchWeight(d.val) });
      setE(d.to, EMPH.daughter);
      const gk = `${d.z},${d.n}`;
      if (!tagGroups.has(gk)) tagGroups.set(gk, { d, to, labels: [], color });
      tagGroups.get(gk).labels.push(label);
    }
    for (const { d, to, labels, color } of tagGroups.values()) {
      const dn = d.to >= 0 ? this.chart.nuclides[d.to] : null;
      const iso = g.isomerFed(i, d); // ²³⁴Th → ²³⁴ᵐPa: the isomer it goes to, with its half-life
      const name = iso ? `${isoText(dn, iso)}  ${fmtHalfLife(iso)}`
        : dn ? `${nucText(dn)}  ${fmtHalfLife(dn)}` : tr(`Z=${d.z}, N=${d.n}（未登録）`, `Z=${d.z}, N=${d.n} (not in the data)`);
      this.addTag(`${labels.join(' / ')}  →  ${name}`, to.clone().add(new THREE.Vector3(0, 1.0, 0)), {
        px: 15, bg: 'rgba(255,255,255,0.95)', color: '#1d1d1f', border: color, prio: 1,
      });
    }

    this.addTag(`${nucText(nuc)}`, sel.clone().add(new THREE.Vector3(0, 1.3, 0)), { px: 20, bg: '#e8364a', color: '#fff', prio: 0 });
    setE(i, EMPH.selected);
    return emph;
  }

  addArc(from, to, cat, { radius = 0.1, opacity = 1, weight = 1, dotted = false, apexTag = null }) {
    const dist = from.distanceTo(to);
    if (dist < 0.01) return;
    const apex = Math.max(from.y, to.y) + 1.0 + 0.16 * dist;
    const ctrl = new THREE.Vector3((from.x + to.x) / 2, 2 * apex - 0.5 * (from.y + to.y), (from.z + to.z) / 2);
    const curve = new THREE.QuadraticBezierCurve3(from, ctrl, to);
    const len = curve.getLength();
    const headLen = Math.min(0.9, len * 0.3);
    const r = radius * (0.45 + 0.55 * weight);
    const tEnd = curve.getUtoTmapping(1 - headLen / len);
    const pts = [];
    for (let k = 0; k <= 40; k++) pts.push(curve.getPoint((k / 40) * tEnd));
    const body = new THREE.CatmullRomCurve3(pts);
    const geo = new THREE.TubeGeometry(body, 48, r, 8, false);
    const color = new THREE.Color(arcColor(cat));
    const mat = new THREE.ShaderMaterial({
      vertexShader: arcVertex,
      fragmentShader: arcFragment,
      uniforms: {
        uColor: { value: color }, uTime: { value: 0 }, uLen: { value: len }, uOpacity: { value: opacity },
        uScale: { value: 1 }, uRadius: { value: r }, uDotted: { value: dotted ? 1 : 0 },
      },
      transparent: opacity < 1,
      depthWrite: opacity >= 1,
    });
    const tube = new THREE.Mesh(geo, mat);
    tube.renderOrder = 5;
    this.group.add(tube);
    this.arcs.push(tube);

    const head = new THREE.Mesh(this.headGeo, new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity }));
    const tangent = curve.getTangent(1).normalize();
    head.position.copy(to);
    head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tangent);
    head.userData.base = new THREE.Vector3(r * 3.2, headLen, r * 3.2);
    head.scale.copy(head.userData.base);
    head.renderOrder = 5;
    this.group.add(head);
    this.heads.push(head);

    if (apexTag) {
      const mid = curve.getPoint(0.5);
      this.addTag(apexTag, mid.add(new THREE.Vector3(0, 0.45, 0)), { px: 14, bg: arcColor(cat), color: '#fff', prio: 2 });
    }
  }

  /** items: [{ idx, text, bg }] — tags that float above these nuclides while they are shown */
  setCallouts(items) {
    for (const c of this.callouts) {
      this.calloutGroup.remove(c);
      c.material.dispose();
    }
    this.callouts = items.map(({ idx, text, bg }) => {
      const s = tagSprite(text, { bg, px: 12.5, prio: 6 });
      s.renderOrder = 9;
      s.userData.idx = idx;
      this.calloutGroup.add(s);
      return s;
    });
  }

  addTag(text, pos, style) {
    const s = tagSprite(text, style);
    s.renderOrder = 10;
    s.position.copy(pos);
    this.group.add(s);
    this.tags.push(s);
  }

  /** keeps arcs readable at any zoom and tags at constant pixel size */
  update(time, camera, viewportW, viewportH) {
    const d = this.focus ? camera.position.distanceTo(this.focus) : 45;
    this.scale = Math.max(1, d / 45);
    for (const a of this.arcs) {
      a.material.uniforms.uTime.value = time;
      a.material.uniforms.uScale.value = this.scale;
    }
    for (const h of this.heads) h.scale.set(h.userData.base.x * this.scale, h.userData.base.y * Math.min(this.scale, 2.2), h.userData.base.z * this.scale);
    const p11 = 1 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    for (const c of this.callouts) {
      const i = c.userData.idx, nuc = this.chart.nuclides[i];
      c.visible = this.chart.visible[i] === 1;
      c.position.set(nuc.n, Math.max(0, this.chart.heightOf(i)) + 0.5, -nuc.z);
    }
    const shown = this.callouts.filter((c) => c.visible);
    for (const t of [...this.tags, ...shown]) {
      const sy = (2 * t.userData.px * 1.25) / (viewportH * p11);
      t.scale.set(sy * t.userData.aspect, sy, 1);
    }
    this.layoutTags(camera, viewportW, viewportH, [...this.tags, ...shown]);
  }

  /** greedy screen-space de-overlap: tags that matter less (larger prio) are lifted until they no longer collide */
  layoutTags(camera, W, H, tags) {
    const placed = [];
    const v = new THREE.Vector3();
    const order = [...tags].sort((a, b) => a.userData.prio - b.userData.prio);
    for (const t of order) {
      v.copy(t.position).project(camera);
      if (v.z > 1) continue;
      const x = ((v.x + 1) / 2) * W, y = ((1 - v.y) / 2) * H;
      const h = t.userData.px * 1.25, w = h * t.userData.aspect;
      let k = 0;
      const rectAt = (k) => ({ l: x - w / 2, r: x + w / 2, t: y - h * (1 + 1.08 * k), b: y - h * 1.08 * k });
      const hits = (a) => placed.some((p) => a.l < p.r && a.r > p.l && a.t < p.b && a.b > p.t);
      const maxLift = t.userData.prio >= 4 ? 3 : 8;
      while (k < maxLift && hits(rectAt(k))) k++;
      // far ancestors give way instead of piling up
      t.visible = !(t.userData.prio >= 4 && hits(rectAt(k)));
      if (!t.visible) continue;
      t.center.y = -1.08 * k;
      placed.push(rectAt(k));
    }
  }
}

/**
 * A name tag drawn over everything else at a fixed size on screen: px high (set each frame in update()), standing
 * on its position. prio: its turn when tags are kept from overlapping (0 first).
 */
function tagSprite(text, { px = 14, bg = null, color = '#fff', border = null, prio = 5 }) {
  const s = makeTextSprite(text, { color, bg, border, weight: 600 });
  s.material.sizeAttenuation = false;
  s.material.depthTest = false;
  s.center.set(0.5, 0);
  s.userData = { px, prio, aspect: s.scale.x / s.scale.y };
  s.scale.set(0, 0, 1);
  return s;
}
