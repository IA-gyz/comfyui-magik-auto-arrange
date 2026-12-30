
// Layout engine regression tests. Run: node tests/layout.test.mjs
// Loads the pure engine via a data URL so no package.json is needed.
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../web/layout.js', import.meta.url), 'utf8');
const { arrange } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) pass++; else { fail++; failures.push(`${name} ${detail}`); }
}

const N = (id, pos = [0, 0], size = [200, 80], properties = {}) =>
  ({ id, pos: [...pos], size: [...size], properties });
const L = (a, b, slot = 0) => ({ id: a.id * 1000 + b.id, origin_id: a.id, target_id: b.id, target_slot: slot });

function overlaps(res, ignore = new Set()) {
  const list = [...res].filter(([n]) => !ignore.has(n));
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) {
      const [na, pa] = list[i], [nb, pb] = list[j];
      if (pa[0] < pb[0] + nb.size[0] && pa[0] + na.size[0] > pb[0] &&
          pa[1] < pb[1] + nb.size[1] && pa[1] + na.size[1] > pb[1])
        return [na.id, nb.id, pa, pb];
    }
  return null;
}

// --- empty input ---
check('empty', (() => { const r = arrange([], [], {}); return r instanceof Map && r.size === 0; })());

// --- simple chain ---
{
  const A = N(1), B = N(2, [0, 300]), C = N(3, [0, 600]);
  const r = arrange([A, B, C], [L(A, B), L(B, C)], { horizontal: 140, vertical: 55 });
  check('chain: placed', r.size === 3);
  check('chain: left-to-right', r.get(A)[0] < r.get(B)[0] && r.get(B)[0] < r.get(C)[0], JSON.stringify([...r]));
  check('chain: no overlap', !overlaps(r), String(overlaps(r)));
}

// --- diamond ---
{
  const A = N(1), B = N(2, [0, 0]), C = N(3, [0, 200]), D = N(4, [0, 400]);
  const r = arrange([A, B, C, D], [L(A, B), L(A, C), L(B, D), L(C, D)], {});
  check('diamond: layers', r.get(A)[0] < r.get(B)[0] && r.get(A)[0] < r.get(C)[0] &&
    r.get(B)[0] < r.get(D)[0] && r.get(C)[0] < r.get(D)[0]);
  check('diamond: no overlap', !overlaps(r), String(overlaps(r)));
}

// --- cycle condensation ---
{
  const A = N(1), B = N(2), C = N(3);
  const r = arrange([A, B, C], [L(A, B), L(B, A), L(A, C)], {});
  check('cycle: all placed', r.size === 3);
  check('cycle: no overlap', !overlaps(r), String(overlaps(r)));
}

// --- helper snap ---
{
  const P = N(1), K = N(2, [400, 0]), S = N(3, [800, 0]);
  const r = arrange([P, K, S], [L(P, K), L(K, S)], { helpers: true, snap: 40 });
  check('helpers: primitive left of main', r.get(P)[0] + P.size[0] <= r.get(K)[0], JSON.stringify([...r]));
  check('helpers: sink right of main', r.get(S)[0] > r.get(K)[0], JSON.stringify([...r]));
  check('helpers: no overlap', !overlaps(r), String(overlaps(r)));
  const r2 = arrange([P, K, S], [L(P, K), L(K, S)], { helpers: false });
  check('helpers off: no overlap', !overlaps(r2), String(overlaps(r2)));
}

// --- vertical flow equals transposed horizontal flow ---
{
  const A = N(1, [0, 0]), B = N(2, [300, 50]), C = N(3, [100, 400]), D = N(4, [500, 300]);
  const links = [L(A, B), L(B, C), L(A, D)];
  const opts = { horizontal: 140, vertical: 55, mode: 'full', passes: 4 };
  const rv = arrange([A, B, C, D], links, { ...opts, direction: 'vertical' });
  const t = n => ({ ...n, pos: [n.pos[1], n.pos[0]], size: [n.size[1], n.size[0]] });
  const tA = t(A), tB = t(B), tC = t(C), tD = t(D);
  const rh = arrange([tA, tB, tC, tD], links, opts);
  let same = true;
  for (const [n, p] of rv) {
    const tn = { 1: tA, 2: tB, 3: tC, 4: tD }[n.id];
    const hp = rh.get(tn);
    if (!hp || hp[1] !== p[0] || hp[0] !== p[1]) same = false;
  }
  check('vertical == transposed horizontal', same, JSON.stringify([...rv]));
  check('vertical: flows downward', rv.get(A)[1] < rv.get(B)[1], JSON.stringify([rv.get(A), rv.get(B)]));
}

// --- pack disconnected components ---
{
  const A = N(1, [0, 0]), B = N(2, [100, 100]);
  const X = N(10, [5000, 5000]), Y = N(11, [5100, 5100]);
  const r = arrange([A, B, X, Y], [L(A, B), L(X, Y)], { pack: true, horizontal: 140 });
  check('pack: all placed', r.size === 4);
  check('pack: no overlap', !overlaps(r), String(overlaps(r)));
  const span1 = Math.max(...[A, B].map(n => r.get(n)[0] + n.size[0]));
  const span2 = Math.min(...[X, Y].map(n => r.get(n)[0]));
  check('pack: components separated', span2 >= span1, `span1=${span1} span2=${span2}`);
}

// --- regression: pack + Lock X must keep the tiling (was a silent no-op) ---
{
  const A = N(1, [0, 0]), B = N(2, [250, 0]);
  const X = N(10, [0, 300]), Y = N(11, [250, 300]);
  const links = [L(A, B), L(X, Y)];
  const packed = arrange([A, B, X, Y], links, { pack: true, horizontal: 140 });
  const r = arrange([A, B, X, Y], links, { pack: true, lockX: true, horizontal: 140 });
  check('pack+lockX: tiling preserved', r.get(X)[0] > r.get(A)[0] + A.size[0],
    `A=${r.get(A)} X=${r.get(X)} (packed A=${packed.get(A)} X=${packed.get(X)})`);
  check('pack+lockX: no overlap', !overlaps(r), String(overlaps(r)));
}

// --- documented engine contract: both axes locked via API is a no-op (dialog prevents this combo) ---
{
  const A = N(1, [0, 0]), B = N(2, [300, 0]);
  const orig = [[1, [0, 0]], [2, [300, 0]]];
  const r = arrange([A, B], [L(A, B)], { lockX: true, lockY: true });
  const got = [...r].map(([n, p]) => [n.id, p]);
  check('lockX+lockY: positions unchanged', JSON.stringify(got) === JSON.stringify(orig), JSON.stringify(got));
}

// --- lock X keeps columns ---
{
  const A = N(1, [77, 20]), B = N(2, [77, 400]), C = N(3, [900, 250]);
  const r = arrange([A, B, C], [L(A, C), L(B, C)], { lockX: true });
  check('lockX: columns preserved', r.get(A)[0] === 77 && r.get(B)[0] === 77 && r.get(C)[0] === 900, JSON.stringify([...r]));
  check('lockX: no overlap', !overlaps(r), String(overlaps(r)));
}

// --- obstacles avoided ---
{
  const A = N(1, [0, 0]), B = N(2, [400, 0]);
  const O = N(9, [200, 0], [200, 80]);
  const r = arrange([A, B], [L(A, B)], { obstacles: [O] });
  const hit = [...r].some(([n, p]) =>
    p[0] < O.pos[0] + O.size[0] && p[0] + n.size[0] > O.pos[0] &&
    p[1] < O.pos[1] + O.size[1] && p[1] + n.size[1] > O.pos[1]);
  check('obstacles: avoided', !hit, JSON.stringify([...r]));
}

// --- locked in-scope nodes keep position ---
{
  const A = N(1, [50, 50], [200, 80], { magikArrangeLocked: true });
  const B = N(2, [0, 0]);
  const r = arrange([A, B], [L(A, B)], {});
  check('locked node: kept', r.get(A)[0] === 50 && r.get(A)[1] === 50, JSON.stringify(r.get(A)));
  check('locked node: no overlap', !overlaps(r), String(overlaps(r)));
}

// --- arrange must not mutate input positions ---
{
  const A = N(1, [10, 20]), B = N(2, [400, 350]);
  arrange([A, B], [L(A, B)], { mode: 'full', pack: true });
  check('no mutation of inputs', A.pos[0] === 10 && A.pos[1] === 20 && B.pos[0] === 400 && B.pos[1] === 350,
    JSON.stringify([A.pos, B.pos]));
}

// --- fuzz: random graphs and dialog-reachable option combinations ---
{
  let seeded = 42;
  const rnd = () => { seeded = (seeded * 1103515245 + 12345) % 2147483648; return seeded / 2147483648; };
  let fuzzFails = 0, firstFail = null;
  for (let iter = 0; iter < 300; iter++) {
    const n = 3 + Math.floor(rnd() * 25);
    const nodes = [];
    for (let i = 0; i < n; i++)
      nodes.push(N(i + 1, [Math.floor(rnd() * 4000) - 2000, Math.floor(rnd() * 4000) - 2000],
        [120 + Math.floor(rnd() * 300), 60 + Math.floor(rnd() * 200)]));
    const links = [];
    const m = Math.floor(rnd() * n * 2);
    for (let k = 0; k < m; k++) {
      const a = nodes[Math.floor(rnd() * n)], b = nodes[Math.floor(rnd() * n)];
      if (a !== b) links.push(L(a, b, Math.floor(rnd() * 4)));
    }
    const lockX = rnd() < 0.2, lockY = rnd() < 0.2;
    const opts = {
      mode: rnd() < 0.5 ? 'balanced' : 'full',
      direction: rnd() < 0.7 ? 'horizontal' : 'vertical',
      horizontal: 20 + Math.floor(rnd() * 400),
      vertical: 10 + Math.floor(rnd() * 200),
      passes: Math.floor(rnd() * 10),
      helpers: rnd() < 0.6, weights: rnd() < 0.6,
      lockX, lockY: lockY && !lockX, // dialog enforces mutual exclusion
      snap: Math.floor(rnd() * 100), hubRepulsion: Math.floor(rnd() * 60),
      pack: rnd() < 0.3,
    };
    try {
      const r = arrange(nodes, links, opts);
      const ov = overlaps(r);
      if (ov) { fuzzFails++; if (!firstFail) firstFail = { iter, opts, ov }; }
    } catch (e) {
      fuzzFails++; if (!firstFail) firstFail = { iter, opts, error: String(e) };
    }
  }
  check('fuzz: 300 random layouts without overlaps/crashes', fuzzFails === 0,
    fuzzFails ? `failures=${fuzzFails} first=${JSON.stringify(firstFail)}` : '');
}

// --- deep-graph regression (P4-1): recursive Tarjan blew the stack on ~4k-node chains ---
{
  const mk = (M, ring) => {
    const ns = Array.from({ length: M }, (_, i) => N(i, [i * 10, 0]));
    const ls = [];
    for (let i = 0; i < M - 1; i++) ls.push(L(ns[i], ns[i + 1]));
    if (ring) ls.push(L(ns[M - 1], ns[0]));
    return { ns, ls };
  };
  for (const ring of [false, true]) {
    const { ns, ls } = mk(5000, ring);
    let res = null, err = null;
    try { res = arrange(ns, ls, { passes: 0 }); } catch (e) { err = e; }
    check(`${ring ? 'ring' : 'chain'} 5000: no stack overflow`, !err, err && String(err));
    check(`${ring ? 'ring' : 'chain'} 5000: all placed & finite`,
      !!res && res.size === 5000 && [...res.values()].every(p => Number.isFinite(p[0]) && Number.isFinite(p[1])));
  }
}

console.log(`layout: ${pass} passed, ${fail} failed`);
for (const f of failures) console.log('  FAIL: ' + f);
if (fail) process.exitCode = 1;
