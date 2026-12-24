import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Resolves the configured local Mailpit SMTP port from `supabase/config.jsonc`
 * (preserving standard `54325` as default and rejecting out-of-range ports).
 */
export function resolveConfiguredLocalMailpitSmtpPort(rootDir = process.cwd()): number {
  const configPath = join(rootDir, 'supabase', 'config.jsonc');
  if (!existsSync(configPath)) return 54325;
  try {
    const raw = readFileSync(configPath, 'utf8');
    const match = raw.match(/"smtp_port"\s*:\s*(\d+)/);
    if (!match?.[1]) return 54325;
    const port = Number.parseInt(match[1], 10);
    if (Number.isSafeInteger(port) && port >= 1024 && port <= 65535) {
      return port;
    }
  } catch {
    /* fall back to standard port */
  }
  return 54325;
}

export interface RunningWorker {
  readonly baseUrl: string;
  stop(): Promise<void>;
}

/**
 * Spawns a real local Cloudflare Worker (`workerd` via `wrangler dev --local`)
 * bound strictly to `127.0.0.1` with an isolated per-port `--persist-to` state
 * directory, explicit test `--var` bindings, and guaranteed process-tree cleanup.
 */
export async function startLocalWorker(
  port: number,
  vars: Record<string, string>,
): Promise<RunningWorker> {
  const persistDir = join(process.cwd(), '.wrangler', `test-state-${port}`);
  const wranglerBin = join(process.cwd(), 'node_modules', 'wrangler', 'bin', 'wrangler.js');

  const args = [
    wranglerBin,
    'dev',
    '--local',
    '--ip',
    '127.0.0.1',
    '--port',
    String(port),
    '--persist-to',
    persistDir,
    '--show-interactive-dev-session=false',
  ];

  const effectiveVars: Record<string, string> = {
    MAILPIT_SMTP_PORT: String(resolveConfiguredLocalMailpitSmtpPort()),
    ...vars,
  };

  for (const [key, value] of Object.entries(effectiveVars)) {
    args.push('--var', `${key}:${value}`);
  }

  const logs: string[] = [];
  const child: ChildProcess = spawn(process.execPath, args, {
    cwd: process.cwd(),
    env: {
      ...process.env,
      WRANGLER_LOG_PATH: join(process.cwd(), '.wrangler', 'logs'),
      CI: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  child.stdout?.on('data', (chunk: Buffer) => logs.push(chunk.toString('utf8')));
  child.stderr?.on('data', (chunk: Buffer) => logs.push(chunk.toString('utf8')));

  const baseUrl = `http://127.0.0.1:${port}`;
  let stopped = false;

  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    if (child.pid) {
      await new Promise<void>((resolve) => {
        if (process.platform === 'win32') {
          const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
          killer.on('close', () => resolve());
          killer.on('error', () => resolve());
        } else {
          child.once('exit', () => resolve());
          child.kill('SIGTERM');
          setTimeout(() => {
            try {
              child.kill('SIGKILL');
            } catch {
              /* already exited */
            }
            resolve();
          }, 3000);
        }
      });
    }
    try {
      rmSync(persistDir, { recursive: true, force: true });
    } catch {
      /* ignore transient Windows file locks on temp state */
    }
  };

  // Poll `/api/v1/health/live` until `workerd` is accepting HTTP connections.
  const deadline = Date.now() + 25_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      await stop();
      throw new Error(`Wrangler exited early (code ${child.exitCode}):\n${logs.join('')}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/v1/health/live`, {
        signal: AbortSignal.timeout(1500),
      });
      if (res.status === 200) {
        ready = true;
        break;
      }
    } catch {
      /* still starting */
    }
    await new Promise((r) => setTimeout(r, 300));
  }

  if (!ready) {
    await stop();
    throw new Error(`Timed out waiting for local Wrangler Worker on ${baseUrl}:\n${logs.join('')}`);
  }

  return { baseUrl, stop };
}
