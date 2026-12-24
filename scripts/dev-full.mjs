import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { resolveLocalSupabaseApiUrl } from './local-supabase-config.mjs';

/**
 * Starts the local Cloudflare Worker (`127.0.0.1:8787`) and the Vite frontend
 * in API development mode (`127.0.0.1:5173`, proxying `/api/v1` same-origin)
 * with graceful shutdown and zero orphan processes on startup failure or Ctrl+C.
 *
 * Prerequisites:
 *   1. Local Supabase running (`npm run db:start`)
 *   2. `.dev.vars` copied from `.dev.vars.example` with local Supabase anon key
 *   3. `.env.development.local` copied from `.env.development.example`
 */

const root = process.cwd();
const devVarsPath = join(root, '.dev.vars');
const envDevPath = join(root, '.env.development.local');

if (!existsSync(devVarsPath)) {
  console.error('Missing .dev.vars. Copy .dev.vars.example to .dev.vars and set your local SUPABASE_ANON_KEY (from `npm run db:status`).');
  process.exit(1);
}

if (!existsSync(envDevPath)) {
  console.error('Missing .env.development.local. Copy .env.development.example to .env.development.local before running `npm run dev:full`.');
  process.exit(1);
}

const localSupabaseApiUrl = resolveLocalSupabaseApiUrl(root);

async function checkLocalSupabase() {
  try {
    const res = await fetch(`${localSupabaseApiUrl}/rest/v1/`, { method: 'HEAD', signal: AbortSignal.timeout(3000) });
    return res.status > 0;
  } catch {
    return false;
  }
}

const supabaseReachable = await checkLocalSupabase();
if (!supabaseReachable) {
  console.error(`Local Supabase API (${localSupabaseApiUrl}) is not reachable. Start it first with \`npm run db:start\`.`);
  process.exit(1);
}

const children = [];
let shuttingDown = false;

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed && child.pid) {
      try {
        if (process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        } else {
          child.kill('SIGTERM');
        }
      } catch {
        /* ignore cleanup races */
      }
    }
  }
  process.exit(code);
}

function launch(label, npmScript) {
  const command = process.platform === 'win32' ? 'cmd.exe' : 'npm';
  const args = process.platform === 'win32' ? ['/d', '/s', '/c', `npm run ${npmScript}`] : ['run', npmScript];
  const child = spawn(command, args, { stdio: 'inherit' });
  children.push(child);
  child.on('exit', (code) => {
    if (!shuttingDown) {
      console.error(`[dev:full] ${label} exited unexpectedly with code ${code ?? 1}. Stopping remaining processes...`);
      shutdown(code ?? 1);
    }
  });
  return child;
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

console.log('[dev:full] Starting Cloudflare Worker (http://127.0.0.1:8787) and Vite API dev server (http://127.0.0.1:5173)...');
launch('worker:dev', 'worker:dev');
launch('dev:api', 'dev:api');
