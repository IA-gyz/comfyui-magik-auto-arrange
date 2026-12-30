
// Extension wiring tests: context-menu patches, group-menu prototype patch, and
// upstream/downstream reachability. Run: node tests/extension.test.mjs
// extension.js is loaded via a data URL with its imports replaced by mocks
// (same convention as comfyui-magik-data-nodes/tests/test_frontend.mjs).
import fs from 'node:fs';

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) pass++; else { fail++; failures.push(`${name} ${detail}`); }
}

// --- minimal DOM/browser mocks ---
const makeEl = id => ({ id, value: '', checked: false, textContent: '', style: {}, onclick: null, addEventListener() {}, removeEventListener() {} });
function makeOverlay() {
  const els = new Map();
  const q = sel => { const id = sel.startsWith('#') ? sel.slice(1) : sel; if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); };
  return {
    els, style: {}, innerHTML: '',
    firstElementChild: { style: {}, querySelector: q, addEventListener() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }) },
    querySelector: q, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {},
    append() {}, contains: () => false, remove() {},
  };
}
let activeOverlay = null;
globalThis.document = { createElement: () => (activeOverlay = makeOverlay()), body: { append() {} } };
globalThis.window = { addEventListener() {}, removeEventListener() {}, innerWidth: 1920, innerHeight: 1080 };
globalThis.localStorage = { getItem: () => null, setItem() {} };
globalThis.alert = () => {};

// --- arrange recorder (stands in for the layout engine) ---
let lastArrange = null;
globalThis.__arrange = (scope, links, opts) => { lastArrange = { scope, links, opts }; return new Map(); };

// --- app/canvas/graph mocks ---
let extension = null;
const graph = { _nodes: [], _groups: [], links: {}, add(e) { this._groups.push(e); return e; } };
const canvas = {
  getCanvasMenuOptions() { return [{ content: 'Canvas item' }]; },
  getNodeMenuOptions(n) { return [{ content: 'Node item' }]; },
  getGroupMenuOptions(g) { return [{ content: 'Group item' }]; },
};
globalThis.app = { registerExtension: e => extension = e, canvas, graph };

// --- load extension.js with imports replaced ---
const source = fs.readFileSync(new URL('../web/extension.js', import.meta.url), 'utf8')
  .replace("import { app } from '../../scripts/app.js';", 'const app = globalThis.app;')
  .replace("import { arrange } from './layout.js';", 'const arrange = globalThis.__arrange;');
await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
await extension.setup();

// --- canvas menu ---
{
  const opts = canvas.getCanvasMenuOptions();
  const contents = opts.map(o => o?.content);
  check('canvas menu: keeps existing items', contents.includes('Canvas item'), JSON.stringify(contents));
  check('canvas menu: entire workflow entry', contents.includes('Magik Auto Arrange: entire workflow'), JSON.stringify(contents));
  check('canvas menu: selected nodes entry', contents.includes('Magik Auto Arrange: selected nodes'), JSON.stringify(contents));
}

// --- node menu ---
{
  const node = { id: 7, properties: {} };
  const contents = canvas.getNodeMenuOptions(node).map(o => o?.content);
  check('node menu: keeps existing items', contents.includes('Node item'), JSON.stringify(contents));
  check('node menu: upstream/downstream entries', contents.includes('Magik Auto Arrange: upstream') && contents.includes('Magik Auto Arrange: downstream'), JSON.stringify(contents));
  check('node menu: lock label', contents.includes('Magik Auto Arrange: lock position'), JSON.stringify(contents));
  node.properties.magikArrangeLocked = true;
  check('node menu: unlock label when locked', canvas.getNodeMenuOptions(node).map(o => o?.content).includes('Magik Auto Arrange: unlock position'));
  // lock toggle callback flips the property
  const toggle = canvas.getNodeMenuOptions(node).find(o => o?.content === 'Magik Auto Arrange: unlock position');
  toggle.callback();
  check('node menu: toggle unlocks', node.properties.magikArrangeLocked === false);
}

// --- legacy canvas group hook (older frontends) ---
{
  const contents = canvas.getGroupMenuOptions({ _bounding: [0, 0, 100, 100] }).map(o => o?.content);
  check('legacy group hook: entry', contents.includes('Magik Auto Arrange: nodes in group'), JSON.stringify(contents));
}

// --- group prototype patch (current frontend builds menus from group.getMenuOptions) ---
{
  class FakeGroup {
    constructor() { this._bounding = [0, 0, 100, 100]; }
    getMenuOptions() { return [{ content: 'Pin' }]; }
  }
  const g1 = new FakeGroup();
  graph.add(g1); // wrapped add triggers the prototype patch
  const c1 = g1.getMenuOptions().map(o => o?.content);
  check('group prototype: entry added', c1.includes('Magik Auto Arrange: nodes in group'), JSON.stringify(c1));
  check('group prototype: builtin items kept', c1.includes('Pin'), JSON.stringify(c1));
  const g2 = new FakeGroup(); // later instances share the patched prototype
  check('group prototype: applies to later groups', g2.getMenuOptions().map(o => o?.content).includes('Magik Auto Arrange: nodes in group'));
}

// --- upstream/downstream reachability (via the menu callback + Preview button) ---
{
  const A = { id: 1, pos: [0, 0], size: [200, 80], properties: {} };
  const B = { id: 2, pos: [300, 0], size: [200, 80], properties: {} };
  const C = { id: 3, pos: [600, 0], size: [200, 80], properties: {} };
  const D = { id: 4, pos: [900, 0], size: [200, 80], properties: {} }; // disconnected
  graph._nodes = [A, B, C, D];
  graph.links = {
    1: { origin_id: 1, target_id: 2 }, 2: { origin_id: 2, target_id: 3 },
    3: { origin_id: 4, target_id: 1 }, 4: { origin_id: 3, target_id: 2 },
  };
  const runScope = content => {
    const cb = canvas.getNodeMenuOptions(B).find(o => o?.content === content);
    cb.callback();               // opens the dialog (mocked DOM) and computes reachability
    lastArrange = null;
    activeOverlay.els.get('maa-preview').onclick(); // Preview -> calculate() -> arrange(scope, ...)
    return new Set(lastArrange.scope.map(n => n.id));
  };
  const up = runScope('Magik Auto Arrange: upstream');
  check('upstream: start + all sources', [...up].sort().join() === '1,2,3,4', JSON.stringify([...up]));
  const down = runScope('Magik Auto Arrange: downstream');
  check('downstream: targets only', [...down].sort().join() === '2,3', JSON.stringify([...down]));
}

// --- undo/dirty change hooks (regression for V2 P2-1) ---
// On current frontends the graph's beforeChange/afterChange are dead hooks; the undo
// tracker listens for canvas emitBeforeChange/emitAfterChange. Apply and the lock
// toggle must fire both paths, in the order the frontend's own edit paths use:
// emitBeforeChange, graph.beforeChange, [mutation], graph.afterChange, emitAfterChange.
{
  const calls = [];
  canvas.emitBeforeChange = () => calls.push('emitBeforeChange');
  canvas.emitAfterChange = () => calls.push('emitAfterChange');
  graph.beforeChange = () => calls.push('beforeChange');
  graph.afterChange = () => calls.push('afterChange');
  const order = 'emitBeforeChange,beforeChange,afterChange,emitAfterChange';

  // lock toggle from the node menu
  const node = { id: 9, pos: [0, 0], size: [100, 100], properties: {} };
  canvas.getNodeMenuOptions(node).find(o => o?.content === 'Magik Auto Arrange: lock position').callback();
  check('lock toggle: change hooks fire in frontend order', calls.join() === order, calls.join());
  check('lock toggle: property flipped', node.properties.magikArrangeLocked === true);

  // Apply (the dialog opened by runScope('downstream') above is still open)
  calls.length = 0;
  activeOverlay.els.get('maa-apply').onclick();
  check('apply: change hooks fire in frontend order', calls.join() === order, calls.join());
}

// --- selection path regression (P4-2): prefer the live selectionView over the deprecated accessor ---
{
  const selNode = { id: 12, pos: [0, 0], size: [100, 100], properties: {} };
  graph._nodes = [selNode];
  canvas.selectionView = { selectedNodes: { 12: selNode } };
  canvas.selected_nodes = { 99: { id: 99, pos: [0, 0], size: [100, 100], properties: {} } }; // would be used if deprecated path won
  canvas.getCanvasMenuOptions().find(o => o?.content === 'Magik Auto Arrange: selected nodes').callback();
  lastArrange = null;
  activeOverlay.els.get('maa-preview').onclick();
  check('selected: uses selectionView.selectedNodes', lastArrange && lastArrange.scope.length === 1 && lastArrange.scope[0].id === 12,
    lastArrange && JSON.stringify(lastArrange.scope.map(n => n.id)));
  activeOverlay.els.get('maa-cancel').onclick();
  delete canvas.selectionView; delete canvas.selected_nodes;
}

// --- hostile settings regression (P3-1): valid-JSON null used to crash dialog open ---
{
  const realGet = globalThis.localStorage.getItem;
  let threw = null;
  try {
    globalThis.localStorage.getItem = () => 'null';
    canvas.getNodeMenuOptions({ id: 11, pos: [0, 0], size: [100, 100], properties: {} });
    graph._nodes = [{ id: 11, pos: [0, 0], size: [100, 100], properties: {} }];
    canvas.getCanvasMenuOptions().find(o => o?.content === 'Magik Auto Arrange: entire workflow').callback();
    activeOverlay.els.get('maa-preview').onclick(); // would throw on settings.mode if not normalized
    activeOverlay.els.get('maa-cancel').onclick();
  } catch (e) { threw = e; }
  globalThis.localStorage.getItem = realGet;
  check('stored "null" settings: dialog opens and previews', !threw, threw && String(threw));
}

console.log(`extension: ${pass} passed, ${fail} failed`);
for (const f of failures) console.log('  FAIL: ' + f);
if (fail) process.exitCode = 1;
