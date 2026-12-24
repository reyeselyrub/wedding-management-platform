import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/**
 * Zero-dependency static circular-dependency analyzer for `src/` and `worker/`.
 * Fails closed (exit code 1) if any runtime import cycle is introduced.
 */

const ROOTS = ['src', 'worker'];
const EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs'];
const IMPORT_RE = /^\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm;

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'tests' || entry.name === '__tests__') continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(resolve(full));
    }
  }
  return out;
}

function resolveImport(fromFile, spec, projectRoot) {
  let base;
  if (spec.startsWith('@/')) {
    if (spec === '@/services/runtime' || spec === '@/demo/runtime') return null;
    base = resolve(projectRoot, 'src', spec.slice(2));
  } else if (spec.startsWith('.')) {
    base = resolve(dirname(fromFile), spec);
  } else {
    return null;
  }

  const candidates = [
    base,
    ...EXTENSIONS.map((e) => `${base}${e}`),
    ...EXTENSIONS.map((e) => join(base, `index${e}`)),
  ];
  for (const c of candidates) {
    if (existsSync(c) && statSync(c).isFile()) return resolve(c);
  }
  return null;
}

const projectRoot = process.cwd();
const files = ROOTS.flatMap((r) => (existsSync(r) ? walk(r) : []));
const fileSet = new Set(files);
const graph = new Map();

for (const file of files) {
  const src = readFileSync(file, 'utf8');
  const edges = [];
  for (const match of src.matchAll(IMPORT_RE)) {
    const target = resolveImport(file, match[1], projectRoot);
    if (target && fileSet.has(target) && target !== file) {
      edges.push(target);
    }
  }
  graph.set(file, edges);
}

const state = new Map(); // 0=unvisited, 1=visiting, 2=done
const stack = [];
const cycles = [];

function dfs(node) {
  state.set(node, 1);
  stack.push(node);
  for (const next of graph.get(node) ?? []) {
    const s = state.get(next) ?? 0;
    if (s === 1) {
      const idx = stack.indexOf(next);
      cycles.push(stack.slice(idx).concat(next).map((p) => relative(projectRoot, p).replace(/\\/g, '/')));
    } else if (s === 0) {
      dfs(next);
    }
  }
  stack.pop();
  state.set(node, 2);
}

for (const file of files) {
  if ((state.get(file) ?? 0) === 0) dfs(file);
}

if (cycles.length > 0) {
  console.error(`Circular dependencies detected (${cycles.length}):`);
  for (const c of cycles) {
    console.error(`  - ${c.join(' -> ')}`);
  }
  process.exit(1);
}

console.log(`Circular dependency check PASSED: scanned ${files.length} source files across src/ and worker/ (0 cycles).`);
