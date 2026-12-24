import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Generates clean UTF-8 (no BOM) TypeScript types from the local Supabase
 * PostgreSQL schema into `src/types/database.generated.ts`.
 * Kept strictly separate from hand-crafted frontend domain types in `src/types/*`.
 */
const targetPath = join(process.cwd(), 'src', 'types', 'database.generated.ts');

const header = [
  '/*',
  ' * AUTO-GENERATED FILE — DO NOT EDIT MANUALLY.',
  ' * Generated from the local Supabase PostgreSQL schema via `npm run db:types`.',
  ' * Frontend domain types remain in `src/types/*` (strictly decoupled from DB rows).',
  ' */',
  '',
].join('\n');

const command = process.platform === 'win32' ? 'cmd.exe' : 'npx';
const args =
  process.platform === 'win32'
    ? ['/d', '/s', '/c', 'npx supabase gen types typescript']
    : ['supabase', 'gen', 'types', 'typescript'];

const raw = execFileSync(command, args, {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'],
});

writeFileSync(targetPath, `${header}${raw.replace(/^\uFEFF/, '')}`, 'utf8');
console.log(`Generated ${targetPath} (${raw.split('\n').length} lines).`);
