// What each viewer file defines, and which other files it reads from.
//
//   node dependencies.mjs [--json] [--check]
//
// The files in src/ are chunks of one script, so a name declared in one file is a global the others read.
// This parses every file with acorn and resolves scopes with eslint-scope. Each name a file reads but does not
// declare is matched against the file that declares it.
// A read made while the page loads (outside any function) is reported apart from a later one,
// because only a load-time read constrains the load order.
//
// --check exits 1 on any of these:
//   a name nothing declares, or a name declared twice;
//   a load-time read of a name that is not yet initialised in the order load-order.txt gives;
//   a read of a file in a higher layer (layer-order.txt lists the layers, lowest first; a trailing / is a folder);
//   a cycle between files.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';
import * as eslintScope from 'eslint-scope';
import globals from 'globals';

const viewer = join(dirname(fileURLToPath(import.meta.url)), '../../src/organella/viewer');
const sections = readFileSync(join(viewer, 'load-order.txt'), 'utf8').split('\n').filter((l) => l && l[0] !== '#');

// Provided by the browser or by a library loaded before the script.
const layers = readFileSync(join(viewer, 'layer-order.txt'), 'utf8').split('\n').filter(Boolean);
const layerOf = (file) => {
  const i = layers.findIndex((l) => (l.endsWith('/') ? file.startsWith(l) : file === l));
  if (i < 0) throw new Error(`${file} is in no layer of layer-order.txt`);
  return i;
};

const environment = new Set([
  ...Object.keys(globals.browser), ...Object.keys(globals.builtin),
  'Plotly', 'bootstrap', 'THREE', 'duckdb',
]);

// What the model layer must not touch: the page, the plotting library and the 3D library belong to the views.
// Writes still to be replaced by a function in the declaring file (`name <- writer`); each step of the view / scene work
// removes some, and the list is meant to reach empty.
const WRITTEN_ELSEWHERE = new Set([
  '_geomCache <- ui/viewer3d/scene-data',
  '_sceneRun <- ui/viewer3d/dock',
  '_sceneHolder <- ui/viewer3d/dock',
  '_objectStage <- ui/viewer3d/dock',
  '_framedFor <- ui/viewer3d/dock',
  '_geomCache <- ui/app/file-loading',
  '_framedFor <- ui/app/file-loading',
  '_objPal <- ui/app/file-loading',
  '_entPal <- ui/app/file-loading',
  '_grpPal <- ui/app/file-loading',
  '_ctInited <- ui/app/file-loading',
]);
const BROWSER_ONLY = new Set(['document', 'window', 'Plotly', 'THREE', 'requestAnimationFrame']);

// The shared objects and who may write into them (`report.x = ...`): a file whose name starts with one of the prefixes.
const OBJECT_WRITERS = { report: ['model/', 'io/'], view: ['ui/'] };

function memberWrites(node, found = new Set()) {
  if (!node || typeof node.type !== 'string') return found;
  const target = node.type === 'AssignmentExpression' ? node.left : node.type === 'UpdateExpression' ? node.argument : null;
  if (target && target.type === 'MemberExpression') {
    let root = target;
    while (root.type === 'MemberExpression') root = root.object;
    if (root.type === 'Identifier' && root.name in OBJECT_WRITERS) found.add(root.name);
  }
  for (const key in node) {
    const child = node[key];
    if (Array.isArray(child)) child.forEach((c) => memberWrites(c, found));
    else if (child && typeof child.type === 'string') memberWrites(child, found);
  }
  return found;
}

const insideFunction = (scope) => {
  for (let s = scope; s; s = s.upper) if (s.type === 'function') return true;
  return false;
};

function analyse(name) {
  const code = readFileSync(join(viewer, 'src', `${name}.js`), 'utf8');
  const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', locations: true, ranges: true });
  const manager = eslintScope.analyze(ast, { ecmaVersion: 2022, sourceType: 'script' });
  const global = manager.globalScope;
  const defines = new Map();
  for (const v of global.variables) {
    const kinds = v.defs.map((d) => d.type);
    if (v.defs.length) defines.set(v.name, kinds.includes('FunctionName') ? 'function' : kinds[0] === 'ClassName' ? 'class' : 'variable');
  }
  const reads = new Map(), writes = new Map(), browserReads = new Set();
  for (const ref of global.through) {
    const id = ref.identifier.name;
    if (BROWSER_ONLY.has(id)) browserReads.add(id);
    if (ref.isWrite() && !defines.has(id)) writes.set(id, (writes.get(id) ?? 0) + 1);
    if (defines.has(id) || environment.has(id)) continue;
    const entry = reads.get(id) ?? { loadTime: false, line: ref.identifier.loc.start.line };
    entry.loadTime ||= !insideFunction(ref.from);
    reads.set(id, entry);
  }
  // A local of the same name would hide the shared object from the code around it.
  const shadows = manager.scopes.filter((s) => s.type !== 'global' && s.type !== 'module')
    .flatMap((s) => s.variables.filter((v) => v.name in OBJECT_WRITERS && v.defs.length).map((v) => v.name));
  return { name, defines, reads, writes, browserReads, objectWrites: memberWrites(ast), shadows };
}

const files = sections.map(analyse);
const owners = new Map();
for (const f of files) for (const n of f.defines.keys()) owners.set(n, [...(owners.get(n) ?? []), f.name]);

const problems = [];
if (sections.at(-1) !== 'ui/app/start') problems.push(`ui/app/start must load last, so every initialiser has run before boot(); the last file is ${sections.at(-1)}`);
const order = new Map(sections.map((s, i) => [s, i]));
const result = files.map((f) => {
  const uses = {};
  for (const [id, { loadTime, line }] of f.reads) {
    const from = owners.get(id);
    if (!from) { problems.push(`${f.name}:${line} reads '${id}', which nothing declares`); continue; }
    const owner = from[0];
    (uses[owner] ??= []).push({ name: id, loadTime });
    if (layerOf(owner) > layerOf(f.name)) problems.push(`${f.name}:${line} reads '${id}' from ${owner}, a higher layer`);
    const kind = files.find((x) => x.name === owner).defines.get(id);
    if (loadTime && kind !== 'function' && order.get(owner) > order.get(f.name))
      problems.push(`${f.name}:${line} reads '${id}' at load time, but ${owner} initialises it later`);
  }
  return { file: f.name, defines: Object.fromEntries(f.defines), uses };
});
// model/ is computation on the report's rows: it does not reach for the page or a drawing library.
for (const f of files) if (f.name.startsWith('model/'))
  for (const id of f.browserReads) problems.push(`${f.name} reads '${id}', which model/ must not use`);
// A global is written only by the file that declares it, except where the exceptions below list it.
for (const f of files) for (const [id, count] of f.writes) {
  const owner = owners.get(id)?.[0];
  if (owner && owner !== f.name && !WRITTEN_ELSEWHERE.has(`${id} <- ${f.name}`))
    problems.push(`${f.name} writes '${id}' ${count}x, but ${owner} declares it`);
}
for (const f of files) for (const id of f.shadows) problems.push(`${f.name} declares a local '${id}', hiding the shared object of that name`);
for (const f of files) for (const id of f.objectWrites)
  if (!OBJECT_WRITERS[id].some((prefix) => f.name.startsWith(prefix))) problems.push(`${f.name} writes into '${id}', which only ${OBJECT_WRITERS[id].join(' and ')} may`);
// In a cycle, no file of it is below the others, so the layers cannot order them.
const edges = new Map(result.map((r) => [r.file, Object.keys(r.uses)]));
const visiting = new Set(), done = new Set();
const visit = (file, trail) => {
  if (done.has(file)) return;
  if (visiting.has(file)) { problems.push(`files depend on each other: ${[...trail.slice(trail.indexOf(file)), file].join(' -> ')}`); return; }
  visiting.add(file);
  for (const next of edges.get(file)) visit(next, [...trail, file]);
  visiting.delete(file); done.add(file);
};
for (const f of edges.keys()) visit(f, []);
for (const [n, from] of owners) if (from.length > 1) problems.push(`'${n}' is declared in ${from.join(', ')}`);

if (process.argv.includes('--json')) console.log(JSON.stringify({ files: result, problems }, null, 1));
else {
  for (const f of result) {
    const total = (xs) => xs.length;
    console.log(`${f.file}  defines ${Object.keys(f.defines).length}`);
    for (const [owner, names] of Object.entries(f.uses)) {
      const now = names.filter((n) => n.loadTime).map((n) => n.name);
      console.log(`    <- ${owner}  (${total(names)} names${now.length ? `; at load time: ${now.join(', ')}` : ''})`);
    }
  }
  console.log(problems.length ? `\n${problems.length} problem(s):\n  ${problems.join('\n  ')}` : '\nno problems');
}
if (process.argv.includes('--check') && problems.length) process.exit(1);
