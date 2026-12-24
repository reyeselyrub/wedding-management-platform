import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Verifies that a production build in `dist/` contains:
 *  - Zero source maps (*.map)
 *  - Zero mock-database keys, fictional demo tokens, demo personas, or demo auth bypasses
 *
 * Run after `npm run build` (e.g. `npm run verify:prod-bundle`).
 */
const DIST_DIR = join(process.cwd(), 'dist');

const FORBIDDEN_MARKERS = [
  'ai:demo-db',
  'ai:demo-session',
  'ai:demo-settings',
  'ai:demo-clock',
  'ai:demo-banner',
  'demo-sophia',
  'demo-eleanor',
  'demo-marcus',
  'demo-okafor',
  'demo-moreau',
  'demo-harriet',
  'demo-expired',
  'demo-revoked',
  'sophia.bennett@example.com',
  'isabelle@example.com',
  'alexander@example.com',
  'Reset demo data',
  'Enter demo dashboard',
  'Explore the dashboard as',
  'Demo sign-in — not real authentication',
  'Portfolio demo controls',
  'Portfolio demo',
  'Demo session',
  'wedding-alexander-isabelle',
  'inv-demo-expired',
  'inv-demo-revoked',
  'Exploring the demo',
  'Resend (simulated)',
  'Simulated, not delivered',
  'Simulated send recorded',
  'Demo mode: no email',
  'Record simulated send',
];

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const files = walk(DIST_DIR);
const sourceMaps = files.filter((f) => f.endsWith('.map'));
const textFiles = files.filter((f) => /\.(js|mjs|cjs|css|html)$/i.test(f));

const violations = [];

for (const mapFile of sourceMaps) {
  violations.push(`Unexpected source map in production dist: ${relative(DIST_DIR, mapFile)}`);
}

for (const file of textFiles) {
  const content = readFileSync(file, 'utf8');
  for (const marker of FORBIDDEN_MARKERS) {
    if (content.includes(marker)) {
      violations.push(`Forbidden demo/mock marker "${marker}" found in ${relative(DIST_DIR, file)}`);
    }
  }
}

console.log(`Scanned ${textFiles.length} production bundle files (${files.length} total files in dist/).`);

if (violations.length > 0) {
  console.error('\nProduction bundle isolation check FAILED:');
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}

console.log('Production bundle isolation check PASSED: 0 source maps, 0 forbidden demo/mock markers.');
